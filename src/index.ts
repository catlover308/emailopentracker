import { authenticate, localDevelopment, webhookAuthorized, type RuntimeEnv } from './auth';
import { HttpError, textField, email, destination, escapeHtml, digest, confidence, readJson, json, MESSAGE_SELECT, type Message } from './core';

const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const now = () => Date.now();

export default {
  async fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext): Promise<Response> {
    let response: Response;
    try { response = await route(request, env, ctx); }
    catch (error) {
      if (error instanceof HttpError) response = json({error: error.message}, error.status);
      else {
        const incident = crypto.randomUUID();
        console.error(JSON.stringify({event: 'request_failed', incident}));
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
    // Keep an operational six-month window. Suppressions deliberately survive.
    await env.DB.batch([
      env.DB.prepare('DELETE FROM events WHERE occurred_at < ?').bind(now() - 180 * 86400000),
      env.DB.prepare('UPDATE links SET label=\'\' WHERE message_id IN (SELECT id FROM messages WHERE created_at < ?)').bind(now() - 180 * 86400000),
      env.DB.prepare('DELETE FROM messages WHERE created_at < ?').bind(now() - 180 * 86400000)
    ]);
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
    if (!['GET', 'HEAD'].includes(request.method) && user.kind !== 'addon') {
      const expectedOrigin = localDevelopment(request, env) ? url.origin : env.PUBLIC_ORIGIN;
      if (request.headers.get('origin') !== expectedOrigin || request.headers.get('x-outreach-action') !== '1') {
        throw new HttpError(403, 'Open this action from the team dashboard.');
      }
    }
    if (path === '/api/me' && request.method === 'GET') return json({email: user.email, local: user.kind === 'local', origin: env.PUBLIC_ORIGIN, admin: user.admin});
    if (path === '/api/messages' && request.method === 'GET') {
      const mine = url.searchParams.get('mine') === '1';
      const result = await env.DB.prepare(`${MESSAGE_SELECT} ${mine ? 'WHERE m.owner=?' : ''} ORDER BY m.created_at DESC LIMIT 500`)
        .bind(...(mine ? [user.email] : [])).all<Message>();
      return json({messages: result.results.map(publicMessage), limit: 500});
    }
    if (path === '/api/messages' && request.method === 'POST') return createMessage(await readJson(request), user.email, env);
    const detail = path.match(/^\/api\/messages\/([\w-]{36})$/);
    if (detail && request.method === 'GET') {
      const row = await env.DB.prepare(`${MESSAGE_SELECT} WHERE m.id=?`).bind(detail[1]).first<Message>();
      if (!row) throw new HttpError(404, 'Message not found.');
      const [events, links] = await Promise.all([
        env.DB.prepare('SELECT id, kind, occurred_at, confidence, detail, link_id FROM events WHERE message_id=? ORDER BY occurred_at DESC LIMIT 200').bind(row.id).all(),
        env.DB.prepare('SELECT id, label, destination FROM links WHERE message_id=? ORDER BY created_at').bind(row.id).all()
      ]);
      return json({message: publicMessage(row), events: events.results, links: links.results});
    }
    if (detail && request.method === 'PATCH') return updateMessage(detail[1], await readJson(request), user.email, env);
    const link = path.match(/^\/api\/messages\/([\w-]{36})\/links$/);
    if (link && request.method === 'POST') return createLink(link[1], await readJson(request), user.email, env);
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
    if (path === '/api/team' || path.startsWith('/api/team/')) {
      if (!user.admin) throw new HttpError(403, 'Only team administrators can manage access.');
      if (path === '/api/team' && request.method === 'GET') {
        const result = await env.DB.prepare('SELECT email, added_by, created_at FROM team_members ORDER BY created_at DESC LIMIT 500').all();
        const admins = (env.ALLOWED_SENDERS || '').split(',').map(a => a.trim().toLowerCase()).filter(Boolean);
        return json({admins, members: result.results});
      }
      if (path === '/api/team' && request.method === 'POST') {
        const member = email((await readJson(request)).email);
        if (!member.endsWith(`@${env.ALLOWED_DOMAIN}`)) throw new HttpError(400, `Use an @${env.ALLOWED_DOMAIN} address.`);
        await env.DB.prepare('INSERT OR IGNORE INTO team_members (email,added_by,created_at) VALUES (?,?,?)').bind(member, user.email, now()).run();
        return json({ok: true});
      }
      if (request.method === 'DELETE') {
        const member = email(decodeURIComponent(path.slice('/api/team/'.length)));
        await env.DB.prepare('DELETE FROM team_members WHERE email=?').bind(member).run();
        return json({ok: true});
      }
    }
    throw new HttpError(404, 'API route not found.');
  }
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
  // Protect the dashboard and every asset even if Access is accidentally removed.
  await authenticate(request, env);
  const assetUrl = new URL(request.url);
  if (path.startsWith('/team/')) assetUrl.pathname = path.slice('/team'.length);
  const response = await env.ASSETS.fetch(new Request(assetUrl, request));
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  return new Response(response.body, {status: response.status, headers});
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

async function createMessage(body: Record<string, unknown>, owner: string, env: RuntimeEnv): Promise<Response> {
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
  return json({message: publicMessage(row), pixelHtml: `<img src="${env.PUBLIC_ORIGIN}/i/${row.pixel_token}.gif" width="1" height="1" alt="" style="width:1px;height:1px;border:0" />`,
    unsubscribeUrl: `${env.PUBLIC_ORIGIN}/u/${row.unsubscribe_token}`}, 201);
}

async function createLink(id: string, body: Record<string, unknown>, owner: string, env: RuntimeEnv): Promise<Response> {
  const message = await ownedMessage(id, owner, env);
  if (message.status !== 'prepared' || !message.tracking_enabled) throw new HttpError(409, 'This tracking record is no longer available for draft insertion.');
  if (await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(message.recipient).first()) throw new HttpError(409, 'This recipient is suppressed.');
  const target = destination(body.destination, env.TRACKED_LINK_HOSTS);
  if (new URL(target).origin === env.PUBLIC_ORIGIN) throw new HttpError(400, 'Use the original destination, not another tracking link.');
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
  const trackedUrl = `${env.PUBLIC_ORIGIN}/l/${link.id}`;
  return json({id: link.id, trackedUrl, html: `<a href="${trackedUrl}">${escapeHtml(label)}</a>`}, 201);
}

async function updateMessage(id: string, body: Record<string, unknown>, owner: string, env: RuntimeEnv): Promise<Response> {
  const message = await ownedMessage(id, owner, env);
  const operations: D1PreparedStatement[] = [];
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
      operations.push(eventStatement(env, id, kind, 'manual', now(), `${kind}:${id}`, 'Recorded by the sender; not verified against Gmail.'));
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
  if (!operations.length) return json({ok: true});
  await env.DB.batch(operations);
  return json({ok: true});
}

function eventStatement(env: RuntimeEnv, messageId: string, kind: string, certainty: string, timestamp: number, dedup: string, detail = '', linkId: string | null = null): D1PreparedStatement {
  return env.DB.prepare('INSERT OR IGNORE INTO events (id,message_id,link_id,kind,occurred_at,confidence,detail,dedup_key) VALUES (?,?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), messageId, linkId, kind, timestamp, certainty, detail, dedup);
}

async function recordSignal(request: Request, env: RuntimeEnv, kind: 'open' | 'click', token: string): Promise<void> {
  const row = kind === 'open'
    ? await env.DB.prepare('SELECT * FROM messages WHERE pixel_token=?').bind(token).first<Message>()
    : await env.DB.prepare('SELECT m.* FROM messages m JOIN links l ON l.message_id=m.id WHERE l.id=?').bind(token).first<Message>();
  if (!row || !row.tracking_enabled || row.status === 'archived') return;
  const suppressed = await env.DB.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(row.recipient).first();
  if (suppressed) return;
  const certainty = row.status === 'prepared' ? 'preview' : confidence(request);
  const timestamp = now();
  // Rate-limit repeats in a one-minute bucket. No IPs or raw user agents retained.
  const dedup = `${kind}:${token}:${certainty}:${Math.floor(timestamp / 60000)}`;
  await eventStatement(env, row.id, kind, certainty, timestamp, dedup, '', kind === 'click' ? token : null).run();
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
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO messages (id,owner,recipient,subject,source,status,created_at,sent_at,pixel_token,unsubscribe_token,provider_id)
      VALUES (?,?,?,?,'smtp2go','active',?,?,?,?,?)`)
      .bind(id, owner, recipient, subject, now(), parsed, crypto.randomUUID(), crypto.randomUUID(), providerId),
    eventStatement(env, id, kind, kind === 'open' || kind === 'click' ? confidence(new Request('https://signal.invalid', {headers: {'user-agent': typeof body['user-agent'] === 'string' ? body['user-agent'] : ''}})) : 'provider', parsed, `smtp:${dedup}`, detail)
  ]);
  // Resubscribe does not automatically reverse a team's suppression decision.
  if (['spam', 'unsubscribe'].includes(kind) || (kind === 'bounce' && body.bounce === 'hard')) await suppress(recipient, `SMTP2GO ${kind}`, env);
  return json({ok: true});
}
