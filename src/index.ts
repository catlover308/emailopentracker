import { authenticate, authenticateToken, localDevelopment, webhookAuthorized, TOKEN_PREFIX, type RuntimeEnv, type User } from './auth';
import { handleMcp } from './mcp';
import { adminRoutes, audit, cleanup, linkHosts, retentionDays } from './admin';
import { HttpError, textField, email, destination, escapeHtml, digest, classify, readJson, readJsonValue, json, decodePath, trackingOrigin, isTrackingUrl, MESSAGE_SELECT, type Message } from './core';

const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const now = () => Date.now();
const BURST_MS = 3000;
const BURST_REASON = 'The image and other tracked links were requested within seconds, a scanner pattern.';
const SENT_WINDOW_MS = 180000;
// Same text as migrations/0005_gmail_sync.sql, which applied it to older events.
const SENT_WINDOW_REASON = 'Within 3 minutes of sending: usually the sender viewing it, or a scan on delivery.';

export default {
  async fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext): Promise<Response> {
    let response: Response;
    try { response = await route(request, env, ctx); }
    catch (error) {
      if (error instanceof HttpError) response = json({error: error.message}, error.status);
      else {
        const incident = crypto.randomUUID();
        // The message and stack go to Workers Logs only; the caller gets the incident ID.
        console.error(JSON.stringify({event: 'request_failed', incident, path: new URL(request.url).pathname.replace(/[0-9a-f-]{36}/gi, ':id'),
          method: request.method, message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined}));
        response = json({error: 'The request could not be completed.', incident}, 500);
      }
    }
    const headers = new Headers(response.headers);
    headers.set('X-Content-Type-Options', 'nosniff');
    if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'no-referrer');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
  },
  async scheduled(_event: ScheduledController, env: RuntimeEnv): Promise<void> {
    await cleanup(env);
  }
} satisfies ExportedHandler<RuntimeEnv>;

async function route(request: Request, env: RuntimeEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/health' && request.method === 'GET') return json({ok: true});
  const pixel = path.match(/^\/i\/([\w-]{36})\.gif$/);
  if (pixel && ['GET', 'HEAD'].includes(request.method)) {
    if (request.method === 'GET') ctx.waitUntil(recordSignal(request, env, 'open', pixel[1]).catch(() => {
      console.error(JSON.stringify({event: 'signal_write_failed', kind: 'open'}));
    }));
    return new Response(request.method === 'HEAD' ? null : GIF, {headers: {
      'Content-Type': 'image/gif', 'Cache-Control': 'private, no-store, no-cache, max-age=0', 'Pragma': 'no-cache', 'Expires': '0'
    }});
  }
  const click = path.match(/^\/l\/([\w-]{36})$/);
  if (click && ['GET', 'HEAD'].includes(request.method)) {
    const link = await env.DB.prepare('SELECT destination FROM links WHERE id=?').bind(click[1]).first<{destination: string}>();
    if (!link) throw new HttpError(404, 'This link is unavailable.');
    if (request.method === 'GET') ctx.waitUntil(recordSignal(request, env, 'click', click[1]).catch(() => {
      console.error(JSON.stringify({event: 'signal_write_failed', kind: 'click'}));
    }));
    // The destination is stored at creation. No URL/query supplied by a visitor is used.
    return new Response(null, {status: 302, headers: {'Location': link.destination, 'Cache-Control': 'no-store'}});
  }
  const unsubscribe = path.match(/^\/u\/([\w-]{36})$/);
  if (unsubscribe) return unsubscribePage(request, env, unsubscribe[1]);
  // The tracking hostname belongs to another site. Only the public tracking
  // paths above are served there; the dashboard, API and MCP stay on the
  // team origin.
  if (trackingOrigin(env) !== env.PUBLIC_ORIGIN && url.host === new URL(trackingOrigin(env)).host) {
    throw new HttpError(404, 'Not found.');
  }
  if (path === '/mcp') {
    const origin = request.headers.get('origin');
    if (origin && origin !== env.PUBLIC_ORIGIN && !localDevelopment(request, env)) throw new HttpError(403, 'Invalid request origin.');
    if (request.method !== 'POST') return new Response(null, {status: 405, headers: {'Allow': 'POST'}});
    let user;
    try { user = await authenticateToken(request, env); }
    catch (error) {
      if (error instanceof HttpError && error.status === 401) return Response.json({error: error.message}, {status: 401, headers: {'WWW-Authenticate': 'Bearer', 'Cache-Control': 'no-store'}});
      throw error;
    }
    return handleMcp(await readJsonValue(request), user, env, {
      list: mine => listMessages(env, mine ? user.email : undefined),
      detail: id => messageDetail(id, env),
      activity: days => recentActivity(env, days),
      create: body => createMessage(body, user.email, env),
      link: (id, body) => createLink(id, body, user.email, env),
      update: (id, body) => updateMessage(id, body, user, env),
      suppressions: async () => (await env.DB.prepare('SELECT recipient, reason, created_at FROM suppressions ORDER BY created_at DESC LIMIT 500').all()).results,
      suppress: (recipient, reason) => suppress(email(recipient), textField(reason, 'reason', 300), env)
    });
  }
  if (path === '/webhooks/smtp2go') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.');
    if (!await webhookAuthorized(request, env)) throw new HttpError(401, 'Invalid webhook authorization.');
    return receiveWebhook(await readJson(request), env);
  }
  if (['/brand.svg', '/brand.png'].includes(path) && request.method === 'GET') return env.ASSETS.fetch(request);
  if (['/', '/team'].includes(path) && ['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, {status: 302, headers: {'Location': '/team/', 'Cache-Control': 'no-store'}});
  }
  if (path.startsWith('/api/')) {
    const user = await authenticate(request, env);
    if (request.method !== 'GET' && user.kind !== 'addon') {
      const expectedOrigin = localDevelopment(request, env) ? url.origin : env.PUBLIC_ORIGIN;
      if (request.headers.get('origin') !== expectedOrigin || request.headers.get('x-outreach-action') !== '1') {
        throw new HttpError(403, 'Open this action from the team dashboard.');
      }
    }
    if (path === '/api/me' && request.method === 'GET') return json({email: user.email, local: user.kind === 'local', origin: env.PUBLIC_ORIGIN, trackingOrigin: trackingOrigin(env), admin: user.admin, owner: user.owner, retentionDays: await retentionDays(env),
      build: {commit: env.GIT_COMMIT || null, version: env.CF_VERSION_METADATA?.id || null, deployedAt: env.CF_VERSION_METADATA?.timestamp || null}});
    if (path === '/api/messages' && request.method === 'GET') {
      const mine = url.searchParams.get('mine') === '1';
      return json({messages: await listMessages(env, mine ? user.email : undefined), limit: 500});
    }
    if (path === '/api/messages' && request.method === 'POST') return json(await createMessage(await readJson(request), user.email, env), 201);
    if (path === '/api/activity' && request.method === 'GET') return json({events: await recentActivity(env, 30), days: 30});
    const detail = path.match(/^\/api\/messages\/([\w-]{36})$/);
    if (detail && request.method === 'GET') return json(await messageDetail(detail[1], env));
    if (detail && request.method === 'PATCH') return json(await updateMessage(detail[1], await readJson(request), user, env, true));
    const link = path.match(/^\/api\/messages\/([\w-]{36})\/links$/);
    if (link && request.method === 'POST') return json(await createLink(link[1], await readJson(request), user.email, env), 201);
    if (path === '/api/gmail/sync' && request.method === 'GET') return json(await gmailWork(user.email, env));
    const found = path.match(/^\/api\/messages\/([\w-]{36})\/gmail$/);
    if (found && request.method === 'POST') return json(await gmailReport(found[1], await readJson(request), user.email, env));
    if (path === '/api/suppressions' && request.method === 'GET') {
      const result = await env.DB.prepare('SELECT recipient, reason, created_at FROM suppressions ORDER BY created_at DESC LIMIT 500').all();
      return json({suppressions: result.results});
    }
    if (path === '/api/suppressions' && request.method === 'POST') {
      const body = await readJson(request);
      const recipient = email(body.recipient);
      const reason = textField(body.reason, 'reason', 300);
      await suppress(recipient, reason, env);
      return json({ok: true});
    }
    if (path.startsWith('/api/suppressions/') && request.method === 'DELETE') {
      if (!user.admin) throw new HttpError(403, 'Only team administrators can remove an address from the list.');
      // Tracking that was disabled for this address stays disabled.
      const recipient = email(decodePath(path.slice('/api/suppressions/'.length)));
      const removed = await env.DB.prepare('DELETE FROM suppressions WHERE recipient=?').bind(recipient).run();
      if (removed.meta.changes) await audit(env, user.email, 'suppression.remove', recipient).run();
      return json({ok: true});
    }
    if (path === '/api/tokens' || path.startsWith('/api/tokens/')) {
      // Tokens are created from a signed-in dashboard session only.
      if (user.kind !== 'access' && user.kind !== 'local') throw new HttpError(403, 'Manage access tokens from the team dashboard.');
      if (path === '/api/tokens' && request.method === 'GET') {
        const result = await env.DB.prepare('SELECT id, name, created_at, last_used_at FROM api_tokens WHERE owner=? ORDER BY created_at DESC LIMIT 50').bind(user.email).all();
        return json({tokens: result.results, endpoint: `${env.PUBLIC_ORIGIN}/mcp`});
      }
      if (path === '/api/tokens' && request.method === 'POST') {
        const name = textField((await readJson(request)).name, 'token name', 80);
        const count = await env.DB.prepare('SELECT COUNT(*) AS count FROM api_tokens WHERE owner=?').bind(user.email).first<{count: number}>();
        if ((count?.count ?? 0) >= 10) throw new HttpError(409, 'Revoke an existing token first. Each account can hold 10.');
        const secret = TOKEN_PREFIX + Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
        const id = crypto.randomUUID();
        await env.DB.prepare('INSERT INTO api_tokens (id,owner,name,token_hash,created_at) VALUES (?,?,?,?,?)').bind(id, user.email, name, await digest(secret), now()).run();
        // The secret is shown once and never stored.
        return json({id, name, token: secret, endpoint: `${env.PUBLIC_ORIGIN}/mcp`}, 201);
      }
      const tokenId = path.match(/^\/api\/tokens\/([\w-]{36})$/);
      if (tokenId && request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM api_tokens WHERE id=? AND owner=?').bind(tokenId[1], user.email).run();
        return json({ok: true});
      }
    }
    const admin = await adminRoutes(request, path, user, env);
    if (admin) return admin;
    throw new HttpError(404, 'API route not found.');
  }
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
  // Protect the dashboard and every asset even if Access is accidentally removed.
  try { await authenticate(request, env); }
  catch (error) {
    // A person opening the dashboard gets a readable page, not a JSON error.
    if (!(error instanceof HttpError) || error.status !== 401 || !request.headers.get('accept')?.includes('text/html')) throw error;
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Team 11096 Outreach</title><main><h1>You don’t have access yet</h1><p>Sign in with your @${escapeHtml(env.ALLOWED_DOMAIN)} Google account. If you already did, ask a team administrator to add your address under Team access, then reload this page.</p></main></html>`,
      {status: 401, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
  }
  const assetUrl = new URL(request.url);
  if (path.startsWith('/team/')) assetUrl.pathname = path.slice('/team'.length);
  const response = await env.ASSETS.fetch(new Request(assetUrl, request));
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  return new Response(response.body, {status: response.status, headers});
}

async function listMessages(env: RuntimeEnv, owner?: string) {
  const result = await env.DB.prepare(`${MESSAGE_SELECT} ${owner ? 'WHERE m.owner=?' : ''} ORDER BY m.created_at DESC LIMIT 500`)
    .bind(...(owner ? [owner] : [])).all<Message>();
  return result.results.map(publicMessage);
}

async function messageDetail(id: string, env: RuntimeEnv) {
  if (!uuidPattern.test(id)) throw new HttpError(404, 'Message not found.');
  const row = await env.DB.prepare(`${MESSAGE_SELECT} WHERE m.id=?`).bind(id).first<Message>();
  if (!row) throw new HttpError(404, 'Message not found.');
  const [events, links] = await Promise.all([
    env.DB.prepare('SELECT id, kind, occurred_at, confidence, detail, link_id FROM events WHERE message_id=? ORDER BY occurred_at DESC LIMIT 200').bind(row.id).all(),
    env.DB.prepare(`SELECT l.id, l.label, l.destination,
      (SELECT COUNT(*) FROM events e WHERE e.link_id=l.id AND e.kind='click' AND e.confidence IN ('unverified','provider')) AS clicks
      FROM links l WHERE l.message_id=? ORDER BY l.created_at`).bind(row.id).all()
  ]);
  return {message: publicMessage(row), events: events.results, links: links.results};
}

// Counted signals and manual records across the team, newest first. Draft
// previews and known automation are left out, as they are from the totals.
async function recentActivity(env: RuntimeEnv, days: number) {
  const result = await env.DB.prepare(`SELECT e.id, e.kind, e.occurred_at, e.confidence, e.message_id, m.company, m.recipient, m.subject, m.owner, l.label AS link_label
    FROM events e JOIN messages m ON m.id=e.message_id LEFT JOIN links l ON l.id=e.link_id
    WHERE e.occurred_at >= ? AND e.confidence NOT IN ('preview','automated')
    ORDER BY e.occurred_at DESC LIMIT 2000`).bind(now() - days * 86400000).all();
  return result.results;
}

function publicMessage(row: Message): Omit<Message, 'pixel_token' | 'unsubscribe_token'> {
  const {pixel_token: _pixel, unsubscribe_token: _unsub, ...message} = row;
  return message;
}

async function ownedMessage(id: string, owner: string, env: RuntimeEnv): Promise<Message> {
  const message = await env.DB.prepare('SELECT * FROM messages WHERE id=?').bind(id).first<Message>();
  if (!message) throw new HttpError(404, 'Message not found.');
  if (message.owner !== owner) throw new HttpError(403, 'Only the sender can change this message.');
  return message;
}

async function createMessage(body: Record<string, unknown>, owner: string, env: RuntimeEnv) {
  const recipient = email(body.recipient);
  const subject = textField(body.subject, 'message label', 200);
  const company = textField(body.company ?? '', 'company', 120, false);
  const id = textField(body.id, 'request ID', 36);
  if (!uuidPattern.test(id)) throw new HttpError(400, 'Use a UUID request ID.');
  if (await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(recipient).first()) {
    throw new HttpError(409, 'This recipient is on the team’s do-not-contact list.');
  }
  await env.DB.prepare(`INSERT OR IGNORE INTO messages
    (id,owner,recipient,company,subject,source,created_at,pixel_token,unsubscribe_token)
    VALUES (?,?,?,?,?,'gmail',?,?,?)`).bind(id, owner, recipient, company, subject, now(), crypto.randomUUID(), crypto.randomUUID()).run();
  const row = await ownedMessage(id, owner, env);
  if (row.recipient !== recipient || row.company !== company || row.subject !== subject) throw new HttpError(409, 'This request ID belongs to another draft.');
  if (row.status !== 'prepared' || !row.tracking_enabled) throw new HttpError(409, 'This tracking record is no longer available for draft insertion.');
  // New tracking URLs use the tracking hostname. URLs issued earlier on the
  // team origin keep working: the same paths are served on both hosts.
  return {message: publicMessage(row), pixelHtml: `<img src="${trackingOrigin(env)}/i/${row.pixel_token}.gif" width="1" height="1" alt="" style="width:1px;height:1px;border:0" />`,
    unsubscribeUrl: `${trackingOrigin(env)}/u/${row.unsubscribe_token}`};
}

async function createLink(id: string, body: Record<string, unknown>, owner: string, env: RuntimeEnv) {
  const message = await ownedMessage(id, owner, env);
  if (message.status !== 'prepared' || !message.tracking_enabled) throw new HttpError(409, 'This tracking record is no longer available for draft insertion.');
  if (await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(message.recipient).first()) throw new HttpError(409, 'This recipient is suppressed.');
  const target = destination(body.destination, await linkHosts(env));
  if (isTrackingUrl(target, env)) throw new HttpError(400, 'Use the original destination, not another tracking link.');
  const label = textField(body.label, 'link text', 200);
  // A label that is itself a URL must identify the actual destination. Ordinary
  // prose labels such as "Sponsorship information" are intentionally allowed.
  if (/^(?:https?:\/\/|www\.)/i.test(label)) {
    let visibleUrl: URL;
    try { visibleUrl = new URL(label.startsWith('www.') ? `https://${label}` : label); }
    catch { throw new HttpError(400, 'Use descriptive link text instead of an invalid URL.'); }
    if (visibleUrl.href !== target) throw new HttpError(400, 'The displayed URL must match the destination. Use descriptive link text instead.');
  }
  await env.DB.prepare('INSERT OR IGNORE INTO links (id,message_id,label,destination,created_at) VALUES (?,?,?,?,?)')
    .bind(crypto.randomUUID(), id, label, target, now()).run();
  const link = await env.DB.prepare('SELECT id FROM links WHERE message_id=? AND destination=? AND label=?').bind(id, target, label).first<{id: string}>();
  if (!link) throw new Error('Link write failed');
  const trackedUrl = `${trackingOrigin(env)}/l/${link.id}`;
  return {id: link.id, trackedUrl, html: `<a href="${trackedUrl}">${escapeHtml(label)}</a>`};
}

// The sender can change anything. From the dashboard, an administrator can also
// archive or stop tracking someone else's conversation (a teammate who left, a
// sponsor who complained), and nothing else.
async function updateMessage(id: string, body: Record<string, unknown>, user: User, env: RuntimeEnv, adminOverride = false) {
  const message = await env.DB.prepare('SELECT * FROM messages WHERE id=?').bind(id).first<Message>();
  if (!message) throw new HttpError(404, 'Message not found.');
  const operations: D1PreparedStatement[] = [];
  let recorded = 'Recorded by the sender; not verified against Gmail.';
  if (message.owner !== user.email) {
    const closing = Object.entries(body).every(([key, value]) => (key === 'status' && value === 'archived') || (key === 'tracking_enabled' && value === false));
    if (!adminOverride || !user.admin || !closing) throw new HttpError(403, 'Only the sender can change this message.');
    recorded = `Recorded by administrator ${user.email}.`;
    operations.push(audit(env, user.email, body.status === 'archived' ? 'conversation.archive' : 'conversation.stop_tracking', message.owner, message.company || message.recipient));
  }
  if (body.status !== undefined) {
    if (!['active', 'replied', 'archived'].includes(String(body.status))) throw new HttpError(400, 'Invalid message status.');
    if (message.status === 'archived' && body.status !== 'archived') throw new HttpError(409, 'Archived records cannot be reactivated.');
    if (body.status === 'active' && message.status !== 'prepared' && message.status !== 'active') throw new HttpError(409, 'This message is already closed.');
    if (body.status === 'active' && await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(message.recipient).first()) {
      throw new HttpError(409, 'This recipient is suppressed.');
    }
    if (body.status !== message.status) {
      operations.push(env.DB.prepare('UPDATE messages SET status=?, sent_at=CASE WHEN ?=\'active\' THEN COALESCE(sent_at,?) ELSE sent_at END, tracking_enabled=CASE WHEN ?=\'archived\' THEN 0 ELSE tracking_enabled END WHERE id=?')
        .bind(body.status, body.status, now(), body.status, id));
      const kind = body.status === 'active' ? 'marked_sent' : String(body.status);
      operations.push(eventStatement(env, id, kind, 'manual', now(), `${kind}:${id}`, recorded));
    }
  }
  if (body.follow_up_at !== undefined) {
    const value = body.follow_up_at;
    if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) throw new HttpError(400, 'Invalid follow-up date.');
    operations.push(env.DB.prepare('UPDATE messages SET follow_up_at=? WHERE id=?').bind(value, id));
  }
  if (body.tracking_enabled !== undefined) {
    if (typeof body.tracking_enabled !== 'boolean') throw new HttpError(400, 'Invalid tracking setting.');
    if (body.tracking_enabled && (body.status ?? message.status) === 'archived') throw new HttpError(409, 'Archived tracking cannot be re-enabled.');
    if (body.tracking_enabled && await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(message.recipient).first()) throw new HttpError(409, 'This recipient is suppressed.');
    operations.push(env.DB.prepare('UPDATE messages SET tracking_enabled=? WHERE id=?').bind(body.tracking_enabled ? 1 : 0, id));
  }
  // An override that changed nothing (already archived) leaves no audit entry.
  if (operations.length > (message.owner !== user.email ? 1 : 0)) await env.DB.batch(operations);
  return {ok: true};
}

function eventStatement(env: RuntimeEnv, messageId: string, kind: string, certainty: string, timestamp: number, dedup: string, detail = '', linkId: string | null = null, held: string | null = null): D1PreparedStatement {
  return env.DB.prepare('INSERT OR IGNORE INTO events (id,message_id,link_id,kind,occurred_at,confidence,detail,dedup_key,held) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), messageId, linkId, kind, timestamp, certainty, detail, dedup, held);
}

async function recordSignal(request: Request, env: RuntimeEnv, kind: 'open' | 'click', token: string): Promise<void> {
  const row = kind === 'open'
    ? await env.DB.prepare('SELECT * FROM messages WHERE pixel_token=?').bind(token).first<Message>()
    : await env.DB.prepare('SELECT m.* FROM messages m JOIN links l ON l.message_id=m.id WHERE l.id=?').bind(token).first<Message>();
  if (!row || !row.tracking_enabled || row.status === 'archived') return;
  const suppressed = await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(row.recipient).first();
  if (suppressed) return;
  const timestamp = now();
  const target = kind === 'click' ? token : null;
  let {confidence: certainty, reason} = classify(request, kind) as {confidence: string, reason: string};
  if (certainty !== 'automated' && row.sent_at !== null && timestamp >= row.sent_at && timestamp < row.sent_at + SENT_WINDOW_MS) {
    certainty = 'automated'; reason = SENT_WINDOW_REASON;
  }
  if (certainty !== 'automated' && row.status !== 'prepared') {
    // Link scanners request the pixel and every link of an email within a
    // moment of each other. A person reading and clicking does not. When that
    // pattern shows up, this request and the ones beside it are reclassified.
    const burst = await env.DB.prepare(`SELECT id FROM events WHERE message_id=? AND kind IN ('open','click')
      AND (confidence IN ('unverified','proxy') OR detail=?) AND occurred_at>=? AND NOT (kind=? AND link_id IS ?)`).bind(row.id, BURST_REASON, timestamp - BURST_MS, kind, target).all<{id: string}>();
    if (burst.results.length) {
      certainty = 'automated'; reason = BURST_REASON;
      await env.DB.batch(burst.results.map(e => env.DB.prepare("UPDATE events SET confidence='automated', detail=? WHERE id=?").bind(BURST_REASON, e.id)));
    }
  }
  // Before the email is known to be sent, a request is a preview. Its own class
  // is held, so it can be restored if Gmail shows the email had already gone out.
  const held = row.status === 'prepared' ? certainty : null;
  if (held) certainty = 'preview';
  // Rate-limit repeats in a one-minute bucket. No IPs, networks or raw user agents retained.
  const dedup = `${kind}:${token}:${certainty}:${Math.floor(timestamp / 60000)}`;
  await eventStatement(env, row.id, kind, certainty, timestamp, dedup, reason, target, held).run();
}

const GMAIL_KINDS: Record<string, string> = {
  replied: 'Reply found in Gmail.',
  auto_reply: 'Automatic reply found in Gmail (out of office or similar). Not counted as a reply.',
  bounce: 'Bounce found in Gmail. The address was added to the do-not-contact list.',
  delayed: 'Delivery delay notice found in Gmail. Gmail is still trying.',
};

/**
 * What the add-on should look for in the sender's Gmail: emails that may have
 * been sent, and sent emails whose threads may have replies. Markers are the
 * tracking paths in the email body, which identify it in the Sent folder.
 * Only the sender's own records are returned.
 */
async function gmailWork(owner: string, env: RuntimeEnv) {
  const since = now() - 60 * 86400000;
  const rows = (await env.DB.prepare(`SELECT * FROM messages WHERE owner=? AND source='gmail' AND created_at>=?
    AND ((status='prepared' AND tracking_enabled=1) OR status='active') ORDER BY created_at DESC LIMIT 100`).bind(owner, since).all<Message>()).results;
  const links = rows.length ? (await env.DB.prepare(`SELECT id, message_id FROM links WHERE message_id IN (${rows.map(() => '?').join(',')})`)
    .bind(...rows.map(r => r.id)).all<{id: string, message_id: string}>()).results : [];
  return {
    me: owner, domain: env.ALLOWED_DOMAIN, trackingOrigin: trackingOrigin(env),
    records: rows.map(r => ({
      id: r.id, recipient: r.recipient, subject: r.subject, status: r.status, created_at: r.created_at, sent_at: r.sent_at,
      thread_id: r.gmail_thread_id,
      markers: [`/i/${r.pixel_token}.gif`, `/u/${r.unsubscribe_token}`, ...links.filter(l => l.message_id === r.id).map(l => `/l/${l.id}`)]
    }))
  };
}

/** Records what the add-on found in the sender's Gmail for one of their emails. */
async function gmailReport(id: string, body: Record<string, unknown>, owner: string, env: RuntimeEnv) {
  const message = await ownedMessage(id, owner, env);
  if (message.status === 'archived') return {ok: true, status: message.status};
  const time = (value: unknown, label: string) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < message.created_at - 86400000 || value > now() + 300000) throw new HttpError(400, `Invalid ${label} time.`);
    return value;
  };
  const operations: D1PreparedStatement[] = [];
  let status = message.status;
  let sentAt = message.sent_at;
  const sent = body.sent as Record<string, unknown> | undefined;
  if (sent !== undefined) {
    if (!sent || typeof sent !== 'object') throw new HttpError(400, 'Invalid sent report.');
    const at = time(sent.at, 'sent');
    const thread = textField(sent.thread_id, 'thread ID', 40);
    if (!/^[0-9a-f]{6,40}$/i.test(thread)) throw new HttpError(400, 'Invalid thread ID.');
    if (status === 'prepared') {
      if (await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(message.recipient).first()) throw new HttpError(409, 'This recipient is suppressed.');
      status = 'active'; sentAt = at;
      operations.push(eventStatement(env, id, 'sent', 'gmail', at, `sent:${id}`, 'Found in Gmail Sent.'));
    } else {
      // Marked sent by hand after it actually went out: Gmail has the real time.
      sentAt = Math.min(sentAt ?? at, at);
    }
    operations.push(env.DB.prepare("UPDATE messages SET status=?, sent_at=?, gmail_thread_id=? WHERE id=?").bind(status, sentAt, thread, id));
    // Requests that came in after it really went out get the class they were
    // held with, and the first minutes after sending are flagged as usual.
    operations.push(env.DB.prepare(`UPDATE events SET
        confidence=CASE WHEN held<>'automated' AND occurred_at<? THEN 'automated' ELSE held END,
        detail=CASE WHEN held<>'automated' AND occurred_at<? THEN ? ELSE detail END
      WHERE message_id=? AND confidence='preview' AND held IS NOT NULL AND occurred_at>=?`)
      .bind(sentAt + SENT_WINDOW_MS, sentAt + SENT_WINDOW_MS, SENT_WINDOW_REASON, id, sentAt));
  }
  const found = body.events;
  if (found !== undefined) {
    if (!Array.isArray(found) || found.length > 20) throw new HttpError(400, 'Invalid Gmail events.');
    for (const raw of found) {
      if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Invalid Gmail event.');
      const event = raw as Record<string, unknown>;
      const kind = String(event.kind);
      if (!(kind in GMAIL_KINDS)) throw new HttpError(400, 'Unsupported Gmail event.');
      const at = time(event.at, 'event');
      const ref = textField(event.ref, 'Gmail message ID', 40);
      operations.push(eventStatement(env, id, kind, 'gmail', at, `gmail:${kind}:${ref}`, GMAIL_KINDS[kind]));
      if (kind === 'replied' && status === 'active') {
        status = 'replied';
        operations.push(env.DB.prepare("UPDATE messages SET status='replied' WHERE id=? AND status='active'").bind(id));
      }
      if (kind === 'bounce') {
        // A group email bounces per address. The add-on names it when the bounce does.
        const address = event.address === undefined ? message.recipient : email(event.address);
        operations.push(env.DB.prepare('INSERT OR IGNORE INTO suppressions (recipient,reason,created_at) VALUES (?,?,?)').bind(address, 'Bounced (found in Gmail)', now()),
          env.DB.prepare('UPDATE messages SET tracking_enabled=0 WHERE recipient=?').bind(address));
      }
    }
  }
  if (operations.length) await env.DB.batch(operations);
  return {ok: true, status};
}

async function suppress(recipient: string, reason: string, env: RuntimeEnv): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO suppressions (recipient,reason,created_at) VALUES (?,?,?)').bind(recipient, reason, now()),
    env.DB.prepare('UPDATE messages SET tracking_enabled=0 WHERE recipient=?').bind(recipient)
  ]);
}

async function unsubscribePage(request: Request, env: RuntimeEnv, token: string): Promise<Response> {
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
  const row = await env.DB.prepare('SELECT * FROM messages WHERE unsubscribe_token=?').bind(token).first<Message>();
  if (!row) throw new HttpError(404, 'This preference link is unavailable.');
  // GET does not mutate: mail scanners routinely visit links.
  if (request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, 'Invalid request origin.');
    await suppress(row.recipient, 'Recipient opted out', env);
  }
  const done = request.method === 'POST';
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Team 11096 email preferences</title><main><h1>${done ? 'Preference saved' : 'Email preferences'}</h1><p>${done ? 'This address has been added to Team 11096’s do-not-contact list and tracking has been disabled.' : 'Stop tracking and add this address to Team 11096’s do-not-contact list.'}</p>${done ? '' : '<form method="post"><button type="submit">Stop sponsor outreach</button></form>'}</main></html>`;
  // A no-referrer document makes browsers send Origin: null on form POSTs.
  // Keep the same-origin confirmation compatible with the origin check while
  // still withholding the capability URL from external destinations.
  return new Response(request.method === 'HEAD' ? null : html, {headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin'}});
}

async function receiveWebhook(body: Record<string, unknown>, env: RuntimeEnv): Promise<Response> {
  const kind = textField(body.event, 'event', 30);
  if (!['processed','delivered','open','click','bounce','spam','unsubscribe','resubscribe','reject'].includes(kind)) throw new HttpError(400, 'Unsupported email event.');
  const recipient = email(body.rcpt);
  const owner = email(body.from_address);
  if (!owner.endsWith(`@${env.ALLOWED_DOMAIN}`)) throw new HttpError(403, 'Sender is outside the team domain.');
  const providerId = textField(body.email_id, 'email ID', 200);
  const subject = textField(body.subject || '(SMTP2GO message)', 'subject', 200);
  if (typeof body.time !== 'string' && typeof body.time !== 'number') throw new HttpError(400, 'Invalid event time.');
  const parsed = typeof body.time === 'number' ? body.time * 1000 : Date.parse(body.time);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > now() + 300000) throw new HttpError(400, 'Invalid event time.');
  const idHash = await digest(`${providerId}:${recipient}`);
  const id = `${idHash.slice(0,8)}-${idHash.slice(8,12)}-${idHash.slice(12,16)}-${idHash.slice(16,20)}-${idHash.slice(20,32)}`;
  const dedup = await digest(JSON.stringify([providerId, recipient, kind, parsed, body.url || '', body.id || '']));
  const detail = kind === 'bounce' && body.bounce === 'hard' ? 'Hard bounce reported by SMTP2GO.' : `Reported by SMTP2GO: ${kind}.`;
  // SMTP2GO forwards the reader's user agent. It is classified like our own
  // requests (without network data) and not stored.
  const signal = kind === 'open' || kind === 'click'
    ? classify(new Request('https://signal.invalid', {headers: {'user-agent': typeof body['user-agent'] === 'string' ? body['user-agent'] : ''}}), kind)
    : null;
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO messages (id,owner,recipient,subject,source,status,created_at,sent_at,pixel_token,unsubscribe_token,provider_id)
      VALUES (?,?,?,?,'smtp2go','active',?,?,?,?,?)`)
      .bind(id, owner, recipient, subject, now(), parsed, crypto.randomUUID(), crypto.randomUUID(), providerId),
    eventStatement(env, id, kind, signal?.confidence ?? 'provider', parsed, `smtp:${dedup}`, signal?.reason ? `${detail} ${signal.reason}` : detail)
  ]);
  // Resubscribe does not automatically reverse a team's suppression decision.
  if (['spam', 'unsubscribe'].includes(kind) || (kind === 'bounce' && body.bounce === 'hard')) await suppress(recipient, `SMTP2GO ${kind}`, env);
  return json({ok: true});
}
