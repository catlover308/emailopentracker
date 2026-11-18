import { HttpError, json } from './core';
import type { RuntimeEnv, User } from './auth';

// A stateless Model Context Protocol endpoint (Streamable HTTP, JSON responses
// only). Each POST carries one JSON-RPC message or a batch; no session is kept.

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = '2025-06-18';

type Row = Record<string, unknown>;
export interface Ops {
  list(mine: boolean): Promise<Row[]>;
  detail(id: string): Promise<{message: Row; events: Row[]; links: Row[]}>;
  activity(days: number): Promise<Row[]>;
  create(body: Row): Promise<{message: Row; pixelHtml: string; unsubscribeUrl: string}>;
  link(id: string, body: Row): Promise<{id: string; trackedUrl: string; html: string}>;
  update(id: string, body: Row): Promise<unknown>;
  suppressions(): Promise<Row[]>;
  suppress(recipient: unknown, reason: unknown): Promise<void>;
}

const INSTRUCTIONS = `Team 11096 sponsor outreach tracker. Conversations are sponsor emails sent from Gmail with a tracked link, an open pixel, or both.
Signals are hints, not proof: image proxies load pixels and security scanners follow links, so an open or click does not confirm a person read the email. Say "open signal" and "link signal", never "they read it".
Statuses: prepared (tracking created, not sent yet; nothing counts), sent (active), replied, archived. The sender's Gmail add-on detects sending, replies, automatic replies and bounces on its own (timeline confidence "gmail"). Senders can also record sent and replied by hand.
Only the sender of a conversation can change it. Never contact an address on the do-not-contact list.
This server does not send email. To track a new email: prepare_tracked_email, add_tracked_link for each link, place the returned HTML in the email body, send it yourself, then update_conversation with status "sent".`;

const str = (description: string, extra: Row = {}) => ({type: 'string', description, ...extra});
const TOOLS = [
  {name: 'list_conversations', title: 'List sponsor conversations',
    description: 'List tracked sponsor emails across the team, newest first, with status, open and link signal counts, last activity and follow-up date.',
    inputSchema: {type: 'object', properties: {
      status: str('Only this status.', {enum: ['prepared', 'sent', 'replied', 'archived']}),
      query: str('Match against company, recipient, label or sender.'),
      mine: {type: 'boolean', description: 'Only conversations I sent.'},
      limit: {type: 'integer', minimum: 1, maximum: 200, description: 'Default 50.'}
    }}, annotations: {readOnlyHint: true}},
  {name: 'get_conversation', title: 'Get one conversation',
    description: 'One conversation with its tracked links (and link signals per link) and its activity timeline.',
    inputSchema: {type: 'object', properties: {id: str('Conversation ID.')}, required: ['id']}, annotations: {readOnlyHint: true}},
  {name: 'list_follow_ups', title: 'List follow-ups',
    description: 'Sent conversations with a follow-up date, due ones first. Also lists prepared emails that were never marked sent.',
    inputSchema: {type: 'object', properties: {}}, annotations: {readOnlyHint: true}},
  {name: 'recent_activity', title: 'Recent signals',
    description: 'Open signals, link signals and manual records across the team, newest first. Draft previews and known scanners are excluded.',
    inputSchema: {type: 'object', properties: {days: {type: 'integer', minimum: 1, maximum: 30, description: 'Look back this many days. Default 7.'}}}, annotations: {readOnlyHint: true}},
  {name: 'prepare_tracked_email', title: 'Prepare tracking for a new email',
    description: 'Create a tracking record for one recipient. Returns the open-pixel HTML and a preferences (opt-out) URL to place in the email body. Fails if the address is on the do-not-contact list. Nothing counts until the conversation is marked sent.',
    inputSchema: {type: 'object', properties: {
      recipient: str('The single To address.'), company: str('Sponsor company name.'),
      label: str('Internal label for the dashboard. Defaults to the date.')
    }, required: ['recipient']}},
  {name: 'add_tracked_link', title: 'Add a tracked link',
    description: 'Create a redirect link for a prepared conversation. Returns the tracked URL and ready-to-insert anchor HTML. The destination must be a public https URL.',
    inputSchema: {type: 'object', properties: {
      conversation_id: str('ID from prepare_tracked_email.'), link_text: str('The text people click.'), url: str('Where the link goes.')
    }, required: ['conversation_id', 'link_text', 'url']}},
  {name: 'update_conversation', title: 'Update a conversation',
    description: 'Mark a conversation sent, replied or archived, set or clear its follow-up date, or turn tracking off. Only works on conversations I sent. Archiving cannot be undone.',
    inputSchema: {type: 'object', properties: {
      id: str('Conversation ID.'), status: str('New status.', {enum: ['sent', 'replied', 'archived']}),
      follow_up_at: {type: ['string', 'null'], description: 'ISO 8601 date-time for the next follow-up, or null to clear it.'},
      disable_tracking: {type: 'boolean', description: 'true stops counting signals for this conversation.'}
    }, required: ['id']}, annotations: {destructiveHint: true}},
  {name: 'list_do_not_contact', title: 'List do-not-contact addresses',
    description: 'Addresses the team must not contact, with the reason.',
    inputSchema: {type: 'object', properties: {}}, annotations: {readOnlyHint: true}},
  {name: 'add_do_not_contact', title: 'Add a do-not-contact address',
    description: 'Add an address to the shared do-not-contact list and disable its existing tracking. Only an administrator can remove it again, from the dashboard.',
    inputSchema: {type: 'object', properties: {email: str('Address to block.'), reason: str('Why, in a few words.')}, required: ['email', 'reason']},
    annotations: {destructiveHint: true}}
];

const iso = (value: unknown) => typeof value === 'number' ? new Date(value).toISOString() : null;
const statusName = (value: unknown) => value === 'active' ? 'sent' : value;
function summary(m: Row) {
  return {id: m.id, company: m.company || null, recipient: m.recipient, label: m.subject, sender: m.owner,
    status: m.suppressed ? 'do_not_contact' : statusName(m.status), open_signals: m.opens, link_signals: m.clicks,
    requests_before_marked_sent: m.previews, created_at: iso(m.created_at), sent_at: iso(m.sent_at),
    last_activity_at: iso(m.last_activity_at), follow_up_at: iso(m.follow_up_at), tracking_enabled: !!m.tracking_enabled};
}

async function call(name: string, input: Row, user: User, ops: Ops): Promise<unknown> {
  switch (name) {
    case 'list_conversations': {
      const status = input.status === 'sent' ? 'active' : input.status;
      const query = typeof input.query === 'string' ? input.query.toLowerCase() : '';
      const limit = Math.min(200, Math.max(1, Number.isInteger(input.limit) ? input.limit as number : 50));
      const rows = (await ops.list(input.mine === true)).filter(m => (!status || m.status === status) &&
        `${m.company} ${m.recipient} ${m.subject} ${m.owner}`.toLowerCase().includes(query));
      return {total: rows.length, conversations: rows.slice(0, limit).map(summary)};
    }
    case 'get_conversation': {
      const result = await ops.detail(String(input.id));
      const names = Object.fromEntries(result.links.map(l => [l.id, l.label || l.destination]));
      return {conversation: summary(result.message), editable_by_me: result.message.owner === user.email,
        links: result.links.map(l => ({text: l.label, destination: l.destination, link_signals: l.clicks})),
        timeline: result.events.map(e => ({at: iso(e.occurred_at), kind: e.kind, confidence: e.confidence,
          link: e.link_id ? names[e.link_id as string] ?? null : undefined, note: e.detail || undefined}))};
    }
    case 'list_follow_ups': {
      const rows = await ops.list(false);
      const open = rows.filter(m => m.status === 'active' && !m.suppressed && m.follow_up_at)
        .sort((a, b) => (a.follow_up_at as number) - (b.follow_up_at as number));
      return {now: new Date().toISOString(),
        due: open.filter(m => (m.follow_up_at as number) <= Date.now()).map(summary),
        upcoming: open.filter(m => (m.follow_up_at as number) > Date.now()).map(summary),
        prepared_not_marked_sent: rows.filter(m => m.status === 'prepared' && !m.suppressed).map(summary)};
    }
    case 'recent_activity': {
      const days = Math.min(30, Math.max(1, Number.isInteger(input.days) ? input.days as number : 7));
      const events = (await ops.activity(days)).slice(0, 200);
      return {days, events: events.map(e => ({at: iso(e.occurred_at), kind: e.kind, confidence: e.confidence, conversation_id: e.message_id,
        company: e.company || null, recipient: e.recipient, label: e.subject, sender: e.owner, link: e.link_label ?? undefined}))};
    }
    case 'prepare_tracked_email': {
      const label = typeof input.label === 'string' && input.label.trim() ? input.label
        : `Email, ${new Date().toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles'})}`;
      const result = await ops.create({id: crypto.randomUUID(), recipient: input.recipient, company: input.company ?? '', subject: label});
      return {conversation: summary(result.message), open_pixel_html: result.pixelHtml, preferences_url: result.unsubscribeUrl,
        next: 'Add links with add_tracked_link. Put the pixel HTML at the end of the HTML body. After the email is sent, call update_conversation with status "sent".'};
    }
    case 'add_tracked_link': {
      const result = await ops.link(String(input.conversation_id), {label: input.link_text, destination: input.url});
      return {tracked_url: result.trackedUrl, html: result.html};
    }
    case 'update_conversation': {
      const body: Row = {};
      if (input.status !== undefined) {
        if (!['sent', 'replied', 'archived'].includes(String(input.status))) throw new HttpError(400, 'Use sent, replied or archived.');
        body.status = input.status === 'sent' ? 'active' : input.status;
      }
      if (input.follow_up_at !== undefined) {
        if (input.follow_up_at === null) body.follow_up_at = null;
        else {
          const parsed = typeof input.follow_up_at === 'string' ? Date.parse(input.follow_up_at) : NaN;
          if (!Number.isFinite(parsed)) throw new HttpError(400, 'Use an ISO 8601 date-time for follow_up_at.');
          body.follow_up_at = parsed;
        }
      }
      if (input.disable_tracking === true) body.tracking_enabled = false;
      if (!Object.keys(body).length) throw new HttpError(400, 'Nothing to change.');
      await ops.update(String(input.id), body);
      return {conversation: summary((await ops.detail(String(input.id))).message)};
    }
    case 'list_do_not_contact':
      return {addresses: (await ops.suppressions()).map(s => ({email: s.recipient, reason: s.reason, added_at: iso(s.created_at)}))};
    case 'add_do_not_contact':
      await ops.suppress(input.email, input.reason);
      return {ok: true};
  }
  throw new HttpError(404, `Unknown tool: ${name}`);
}

async function handle(message: unknown, user: User, ops: Ops): Promise<Row | null> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return {jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Invalid request.'}};
  const {id, method, params} = message as {id?: unknown; method?: unknown; params?: Row};
  // Notifications and client responses need no reply.
  if (id === undefined || id === null || typeof method !== 'string') return null;
  const ok = (result: unknown) => ({jsonrpc: '2.0', id, result});
  switch (method) {
    case 'initialize': {
      const wanted = params?.protocolVersion;
      return ok({protocolVersion: typeof wanted === 'string' && VERSIONS.includes(wanted) ? wanted : LATEST,
        capabilities: {tools: {}}, serverInfo: {name: 'frc11096-outreach', title: '11096 Outreach', version: '1.0.0'}, instructions: INSTRUCTIONS});
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({tools: TOOLS});
    case 'tools/call': {
      const name = typeof params?.name === 'string' ? params.name : '';
      const input = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments as Row : {};
      try {
        return ok({content: [{type: 'text', text: JSON.stringify(await call(name, input, user, ops), null, 2)}]});
      } catch (error) {
        // Validation and permission failures are tool results the model can act on.
        if (error instanceof HttpError) return ok({content: [{type: 'text', text: error.message}], isError: true});
        throw error;
      }
    }
  }
  return {jsonrpc: '2.0', id, error: {code: -32601, message: `Method not found: ${method}`}};
}

export async function handleMcp(body: unknown, user: User, _env: RuntimeEnv, ops: Ops): Promise<Response> {
  if (Array.isArray(body)) {
    if (!body.length || body.length > 20) throw new HttpError(400, 'Invalid batch.');
    const replies = [];
    for (const message of body) { const reply = await handle(message, user, ops); if (reply) replies.push(reply); }
    return replies.length ? json(replies) : new Response(null, {status: 202});
  }
  const reply = await handle(body, user, ops);
  return reply ? json(reply) : new Response(null, {status: 202});
}
