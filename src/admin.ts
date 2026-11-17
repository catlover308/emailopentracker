import { HttpError, email, readJson, json, decodePath } from './core';
import { ownerList, type RuntimeEnv, type User } from './auth';

// Administration: team roles, dashboard-managed settings, every member's
// assistant tokens, system status and the audit trail.

const DAY = 86400000;
const RETENTION_DEFAULT = 180;
const RETENTION_MIN = 30;
const RETENTION_MAX = 730;
const AUDIT_DAYS = 365;

async function setting(env: RuntimeEnv, key: string): Promise<string | null> {
  return await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first<string>('value');
}

function saveSetting(env: RuntimeEnv, key: string, value: string, actor: string): D1PreparedStatement {
  return env.DB.prepare(`INSERT INTO settings (key,value,updated_by,updated_at) VALUES (?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .bind(key, value, actor, Date.now());
}

// The dashboard setting wins; TRACKED_LINK_HOSTS is the deployment default.
export async function linkHosts(env: RuntimeEnv): Promise<string> {
  return await setting(env, 'link_hosts') ?? env.TRACKED_LINK_HOSTS ?? '';
}

export async function retentionDays(env: RuntimeEnv): Promise<number> {
  const value = Number(await setting(env, 'retention_days'));
  return Number.isInteger(value) && value >= RETENTION_MIN && value <= RETENTION_MAX ? value : RETENTION_DEFAULT;
}

export function audit(env: RuntimeEnv, actor: string, action: string, target = '', detail = ''): D1PreparedStatement {
  return env.DB.prepare('INSERT INTO audit_log (actor,action,target,detail,created_at) VALUES (?,?,?,?,?)')
    .bind(actor, action, target, detail, Date.now());
}

// Daily cleanup. Suppressions deliberately survive; bare redirects keep working.
export async function cleanup(env: RuntimeEnv): Promise<void> {
  const cutoff = Date.now() - await retentionDays(env) * DAY;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM events WHERE occurred_at < ?').bind(cutoff),
    env.DB.prepare('UPDATE links SET label=\'\' WHERE message_id IN (SELECT id FROM messages WHERE created_at < ?)').bind(cutoff),
    env.DB.prepare('DELETE FROM messages WHERE created_at < ?').bind(cutoff),
    env.DB.prepare('DELETE FROM audit_log WHERE created_at < ?').bind(Date.now() - AUDIT_DAYS * DAY),
    saveSetting(env, 'last_cleanup', String(Date.now()), 'system')
  ]);
}

// "*" for any public HTTPS host, or a list of exact hostnames. Pasted URLs are
// reduced to their hostname.
function normalizeHosts(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8000) throw new HttpError(400, 'Invalid list of sites.');
  const hosts = [...new Set(value.split(/[\s,]+/).filter(Boolean).map(entry => {
    const host = entry.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '');
    if (host !== '*' && (host.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host))) {
      throw new HttpError(400, `“${entry.slice(0, 80)}” is not a site address. Use hostnames such as sponsor.frc11096.org.`);
    }
    return host;
  }))];
  if (!hosts.length) throw new HttpError(400, 'List at least one site, or allow any public site.');
  if (hosts.length > 100) throw new HttpError(400, 'List at most 100 sites.');
  return hosts.includes('*') ? '*' : hosts.join(',');
}

type Stats = {conversations: number; last_tracked_at: number | null; tokens: number; token_used_at: number | null};

export async function adminRoutes(request: Request, path: string, user: User, env: RuntimeEnv): Promise<Response | null> {
  if (path !== '/api/team' && !path.startsWith('/api/team/') && !path.startsWith('/api/admin/')) return null;
  if (!user.admin) throw new HttpError(403, 'Only team administrators can manage access and settings.');
  const method = request.method;
  const owners = ownerList(env);

  if (path === '/api/team' && method === 'GET') {
    const [members, sent, tokens] = await env.DB.batch([
      env.DB.prepare('SELECT email, role, added_by, created_at FROM team_members ORDER BY created_at DESC, email LIMIT 500'),
      env.DB.prepare('SELECT owner, COUNT(*) AS conversations, MAX(created_at) AS last_tracked_at FROM messages GROUP BY owner'),
      env.DB.prepare('SELECT owner, COUNT(*) AS tokens, MAX(last_used_at) AS token_used_at FROM api_tokens GROUP BY owner')
    ]) as [D1Result<{email: string; role: string; added_by: string; created_at: number}>, D1Result<{owner: string} & Partial<Stats>>, D1Result<{owner: string} & Partial<Stats>>];
    const stats = new Map<string, Stats>();
    const entry = (address: string) => stats.get(address) ?? stats.set(address, {conversations: 0, last_tracked_at: null, tokens: 0, token_used_at: null}).get(address)!;
    for (const row of [...sent.results, ...tokens.results]) { const {owner, ...rest} = row; Object.assign(entry(owner), rest); }
    const current = new Set([user.email, ...owners, ...members.results.map(member => member.email)]);
    return json({
      you: user.email, domain: env.ALLOWED_DOMAIN, admins: owners,
      owners: owners.map(address => ({email: address, ...entry(address)})),
      members: members.results.filter(member => !owners.includes(member.email)).map(member => ({...member, ...entry(member.email)})),
      // People who tracked email and no longer have access. Their records stay.
      former: sent.results.filter(row => !current.has(row.owner)).map(row => ({email: row.owner, conversations: row.conversations}))
    });
  }
  if (path === '/api/team' && method === 'POST') {
    const body = await readJson(request);
    const list = Array.isArray(body.emails) ? body.emails : [body.email];
    if (!list.length || list.length > 50) throw new HttpError(400, 'Add between 1 and 50 addresses at a time.');
    const role = body.role ?? 'member';
    if (role !== 'member' && role !== 'admin') throw new HttpError(400, 'Invalid role.');
    const members = [...new Set(list.map(email))].filter(address => !owners.includes(address));
    for (const member of members) {
      if (!member.endsWith(`@${env.ALLOWED_DOMAIN}`)) throw new HttpError(400, `Use @${env.ALLOWED_DOMAIN} addresses. ${member} is outside the team domain.`);
    }
    if (!members.length) return json({ok: true, added: 0});
    const results = await env.DB.batch(members.map(member =>
      env.DB.prepare('INSERT INTO team_members (email,added_by,created_at,role) VALUES (?,?,?,?) ON CONFLICT(email) DO NOTHING').bind(member, user.email, Date.now(), role)));
    const added = members.filter((_, index) => results[index].meta.changes > 0);
    if (added.length) await audit(env, user.email, 'team.add', added.join(', '), role === 'admin' ? 'As administrator' : '').run();
    return json({ok: true, added: added.length});
  }
  if (path.startsWith('/api/team/') && (method === 'PATCH' || method === 'DELETE')) {
    const member = email(decodePath(path.slice('/api/team/'.length)));
    if (owners.includes(member)) throw new HttpError(409, 'Owners are set in the deployment configuration and cannot be changed here.');
    if (member === user.email) throw new HttpError(409, 'Ask another administrator to change your own access.');
    if (method === 'PATCH') {
      const role = (await readJson(request)).role;
      if (role !== 'member' && role !== 'admin') throw new HttpError(400, 'Invalid role.');
      const result = await env.DB.prepare('UPDATE team_members SET role=? WHERE email=? AND role<>?').bind(role, member, role).run();
      if (result.meta.changes) await audit(env, user.email, 'team.role', member, role === 'admin' ? 'Made administrator' : 'Made member').run();
      else if (!await env.DB.prepare('SELECT 1 FROM team_members WHERE email=?').bind(member).first()) throw new HttpError(404, 'That address is not on the team.');
      return json({ok: true});
    }
    // Removing access also revokes the person's assistant tokens.
    const [removed] = await env.DB.batch([
      env.DB.prepare('DELETE FROM team_members WHERE email=?').bind(member),
      env.DB.prepare('DELETE FROM api_tokens WHERE owner=?').bind(member)
    ]);
    if (removed.meta.changes) await audit(env, user.email, 'team.remove', member).run();
    return json({ok: true});
  }

  if (path === '/api/admin/tokens' && method === 'GET') {
    const result = await env.DB.prepare('SELECT id, owner, name, created_at, last_used_at FROM api_tokens ORDER BY created_at DESC LIMIT 500').all();
    return json({tokens: result.results});
  }
  const tokenId = path.match(/^\/api\/admin\/tokens\/([\w-]{36})$/);
  if (tokenId && method === 'DELETE') {
    const token = await env.DB.prepare('DELETE FROM api_tokens WHERE id=? RETURNING owner, name').bind(tokenId[1]).first<{owner: string; name: string}>();
    if (token) await audit(env, user.email, 'token.revoke', token.owner, token.name).run();
    return json({ok: true});
  }

  if (path === '/api/admin/settings' && method === 'GET') {
    const stored = await setting(env, 'link_hosts');
    return json({
      linkHosts: stored ?? env.TRACKED_LINK_HOSTS ?? '', linkHostsSource: stored === null ? 'default' : 'dashboard',
      retentionDays: await retentionDays(env), retentionRange: [RETENTION_MIN, RETENTION_MAX]
    });
  }
  if (path === '/api/admin/settings' && method === 'PUT') {
    const body = await readJson(request);
    const operations: D1PreparedStatement[] = [];
    if (body.linkHosts !== undefined) {
      const hosts = normalizeHosts(body.linkHosts);
      operations.push(saveSetting(env, 'link_hosts', hosts, user.email),
        audit(env, user.email, 'settings.link_hosts', '', hosts === '*' ? 'Any public HTTPS site' : hosts.slice(0, 500)));
    }
    if (body.retentionDays !== undefined) {
      const days = body.retentionDays;
      if (typeof days !== 'number' || !Number.isInteger(days) || days < RETENTION_MIN || days > RETENTION_MAX) {
        throw new HttpError(400, `Keep records between ${RETENTION_MIN} and ${RETENTION_MAX} days.`);
      }
      operations.push(saveSetting(env, 'retention_days', String(days), user.email), audit(env, user.email, 'settings.retention', '', `${days} days`));
    }
    if (!operations.length) throw new HttpError(400, 'Nothing to change.');
    await env.DB.batch(operations);
    return json({ok: true});
  }

  if (path === '/api/admin/overview' && method === 'GET') {
    const [counts, log, cleaned] = await Promise.all([
      env.DB.prepare(`SELECT (SELECT COUNT(*) FROM messages) AS conversations, (SELECT COUNT(*) FROM events) AS events,
        (SELECT COUNT(*) FROM links) AS links, (SELECT COUNT(*) FROM suppressions) AS suppressions,
        (SELECT COUNT(*) FROM team_members) AS members, (SELECT COUNT(*) FROM api_tokens) AS tokens,
        (SELECT MIN(created_at) FROM messages) AS oldest_conversation_at, (SELECT MAX(occurred_at) FROM events) AS latest_event_at`).first(),
      env.DB.prepare('SELECT id, actor, action, target, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 100').all(),
      setting(env, 'last_cleanup')
    ]);
    return json({
      counts, audit: log.results, lastCleanupAt: cleaned ? Number(cleaned) : null,
      config: {
        publicOrigin: env.PUBLIC_ORIGIN, trackingOrigin: env.TRACKING_ORIGIN || env.PUBLIC_ORIGIN, domain: env.ALLOWED_DOMAIN,
        owners, addon: !!env.GOOGLE_ADDON_AUDIENCE, access: !!(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD),
        // Whether the optional provider webhook has a usable secret. The secret itself is never returned.
        webhook: (env.SMTP2GO_WEBHOOK_SECRET?.length ?? 0) >= 32
      }
    });
  }
  return null;
}
