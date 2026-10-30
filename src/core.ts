export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function textField(value: unknown, name: string, max = 200, required = true): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new HttpError(400, `Invalid ${name}.`);
  }
  const result = value.trim();
  if (required && !result) throw new HttpError(400, `${name} is required.`);
  return result;
}

export function email(value: unknown): string {
  const result = textField(value, 'email address', 254).toLowerCase();
  if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(result)) {
    throw new HttpError(400, 'Enter one email address.');
  }
  return result;
}

export function destination(value: unknown, allowedHosts?: string): string {
  const input = textField(value, 'link URL', 2048);
  let url: URL;
  try { url = new URL(input); } catch { throw new HttpError(400, 'Enter a complete HTTPS link.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.hostname === 'localhost' || !url.hostname.includes('.') ||
      /(^|\.)(local|internal|test|invalid)$/.test(url.hostname) ||
      /^[\d.]+$/.test(url.hostname) || url.hostname.includes(':') ||
      url.hostname.endsWith('.localhost')) {
    throw new HttpError(400, 'Use a public HTTPS link without credentials or a custom port.');
  }
  // Exact hosts only (or a lone "*" for any public HTTPS host): no suffix matching, URL shorteners or arbitrary
  // redirects that could lend the team's hostname to an unrelated destination.
  const hosts = (allowedHosts || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
  if (!hosts.includes('*') && !hosts.includes(url.hostname)) throw new HttpError(400, 'Use an approved team link. Ask the maintainer to approve another destination host.');
  return url.href;
}

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]!));
}

export async function digest(value: string): Promise<string> {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2, '0')).join('');
}

export function confidence(request: Request): 'automated' | 'proxy' | 'unverified' {
  const ua = request.headers.get('user-agent') || '';
  const purpose = `${request.headers.get('purpose') || ''} ${request.headers.get('sec-purpose') || ''}`;
  if (/prefetch|preview/i.test(purpose) || /bot\b|crawler|spider|proofpoint|mimecast|barracuda|headless|urlscan|safelinks|python-requests|curl\/|wget\//i.test(ua)) return 'automated';
  if (/googleimageproxy|google image proxy|icloud.*proxy|apple.*mail.*proxy/i.test(ua)) return 'proxy';
  return 'unverified';
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Use application/json.');
  }
  if (!request.body) throw new HttpError(400, 'JSON body is required.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 32768) { await reader.cancel(); throw new HttpError(413, 'Request is too large.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch { throw new HttpError(400, 'Invalid JSON object.'); }
}

export function json(value: unknown, status = 200): Response {
  return Response.json(value, {status, headers: {'Cache-Control': 'no-store'}});
}

export const MESSAGE_SELECT = `SELECT m.*,
  (SELECT COUNT(*) FROM events e WHERE e.message_id=m.id AND e.kind='open' AND e.confidence IN ('unverified','proxy','provider')) AS opens,
  (SELECT COUNT(*) FROM events e WHERE e.message_id=m.id AND e.kind='click' AND e.confidence IN ('unverified','provider')) AS clicks,
  (SELECT COUNT(*) FROM events e WHERE e.message_id=m.id AND e.confidence='automated') AS automated,
  (SELECT MAX(occurred_at) FROM events e WHERE e.message_id=m.id AND e.confidence NOT IN ('preview','automated')) AS last_activity_at,
  (SELECT kind FROM events e WHERE e.message_id=m.id AND e.kind IN ('delivered','bounce','spam','reject','unsubscribe') ORDER BY occurred_at DESC, rowid DESC LIMIT 1) AS delivery_status,
  EXISTS(SELECT 1 FROM suppressions s WHERE s.recipient=m.recipient) AS suppressed
  FROM messages m`;

export interface Message {
  id: string; owner: string; recipient: string; company: string; subject: string;
  source: 'gmail' | 'smtp2go'; status: 'prepared' | 'active' | 'replied' | 'archived';
  created_at: number; sent_at: number | null; follow_up_at: number | null;
  pixel_token: string; unsubscribe_token: string; provider_id: string | null; tracking_enabled: number;
}
