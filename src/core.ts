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

// Tracking URLs may live on a different hostname from the dashboard and API.
// Without TRACKING_ORIGIN they stay on the public origin.
export function trackingOrigin(env: {PUBLIC_ORIGIN: string; TRACKING_ORIGIN?: string}): string {
  return env.TRACKING_ORIGIN || env.PUBLIC_ORIGIN;
}

// True when a destination is itself one of this service's pixel, redirect or
// preference URLs. The rest of the tracking hostname (the sponsor site) is a
// normal destination.
export function isTrackingUrl(target: string, env: {PUBLIC_ORIGIN: string; TRACKING_ORIGIN?: string}): boolean {
  const url = new URL(target);
  if (url.origin === env.PUBLIC_ORIGIN) return true;
  return url.origin === trackingOrigin(env) && /^\/[ilu]\//.test(url.pathname);
}

export function decodePath(value: string): string {
  try { return decodeURIComponent(value); } catch { throw new HttpError(400, 'Invalid address.'); }
}

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]!));
}

export async function digest(value: string): Promise<string> {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2, '0')).join('');
}

export type Certainty = 'automated' | 'proxy' | 'unverified';
export interface Classification { confidence: Certainty; reason: string }

// Networks that host servers, not mail readers. A pixel or link request from
// one of these is a scanner, a link checker or a script, not a person.
// Microsoft (8075) is deliberately absent: Outlook clients fetch from it too.
const HOSTING_ASNS = new Map<number, string>([
  [16509, 'Amazon Web Services'], [14618, 'Amazon Web Services'], [8987, 'Amazon Web Services'],
  [396982, 'Google Cloud'], [14061, 'DigitalOcean'], [16276, 'OVH'], [24940, 'Hetzner'],
  [63949, 'Akamai Linode'], [20473, 'Vultr'], [31898, 'Oracle Cloud'], [45102, 'Alibaba Cloud'],
  [132203, 'Tencent Cloud'], [37963, 'Alibaba Cloud'], [9009, 'M247'], [212238, 'Datacamp'],
  [51167, 'Contabo'], [62567, 'DigitalOcean'], [36352, 'ColoCrossing'], [397423, 'Tier.Net'],
]);
const APPLE_ASNS = new Set([714, 6185]);
const GOOGLE_ASNS = new Set([15169, 36040, 19527]);
const YAHOO_ASNS = new Set([10310, 36646, 26101, 34010]);

const SCANNER_UA = /bot\b|bot\/|crawler|spider|proofpoint|mimecast|barracuda|forcepoint|symantec|trend ?micro|sophos|fortiguard|zscaler|cisco|ironport|checkpoint|headless|phantomjs|puppeteer|playwright|selenium|urlscan|safelinks|scanner|preview|python|curl\/|wget\/|go-http-client|okhttp|java\/|libwww|node-fetch|axios|undici|httpclient|http_request|facebookexternalhit|slack|discord|whatsapp|telegram|skypeuri|linkedin|embedly/i;

/**
 * Classifies a pixel or link request from the request alone. Cloudflare's
 * network data (ASN) and headers are read here and never stored: only the
 * class and a fixed, human-readable reason are kept.
 */
export function classify(request: Request, kind: 'open' | 'click'): Classification {
  const ua = (request.headers.get('user-agent') || '').trim();
  const purpose = `${request.headers.get('purpose') || ''} ${request.headers.get('sec-purpose') || ''} ${request.headers.get('x-purpose') || ''} ${request.headers.get('x-moz') || ''}`;
  const cf = (request as Request & {cf?: IncomingRequestCfProperties}).cf;
  const asn = typeof cf?.asn === 'number' ? cf.asn : undefined;
  const automated = (reason: string): Classification => ({confidence: 'automated', reason});

  if (/prefetch|prerender|preview/i.test(purpose)) return automated('Prefetch request, not a person.');
  if (cf?.verifiedBotCategory) return automated(`Verified bot (${String(cf.verifiedBotCategory).slice(0, 60)}).`);
  if (!ua) return automated('No browser or mail client identified.');

  const googleProxy = /googleimageproxy|google image proxy|ggpht\.com/i.test(ua);
  const yahooProxy = /yahoomailproxy/i.test(ua);
  if (googleProxy || yahooProxy) {
    // The proxy name in a user agent is trivial to fake. When Cloudflare says
    // where the request came from, it has to be the provider's own network.
    const expected = googleProxy ? GOOGLE_ASNS : YAHOO_ASNS;
    if (asn !== undefined && !expected.has(asn)) return automated('Claims to be a mail image proxy from another network.');
    return {confidence: 'proxy', reason: googleProxy ? 'Gmail image proxy.' : 'Yahoo Mail image proxy.'};
  }
  if (SCANNER_UA.test(ua)) return automated('Known scanner or automated client.');
  if (asn !== undefined && HOSTING_ASNS.has(asn)) return automated(`From a server network (${HOSTING_ASNS.get(asn)}), not a mail reader.`);
  if (kind === 'open') {
    // Apple Mail Privacy Protection downloads every image when mail arrives,
    // whether or not it is read, with a bare "Mozilla/5.0" user agent.
    if (APPLE_ASNS.has(asn ?? -1) || /^Mozilla\/5\.0$/.test(ua)) return automated('Apple Mail Privacy Protection loads images on delivery, read or not.');
    // A mail client asking for an image accepts images. Scanners often ask for
    // HTML or send no Accept header at all.
    const accept = request.headers.get('accept');
    if (accept !== null && !/image\/|\*\/\*/i.test(accept)) return automated('Did not ask for an image.');
  }
  return {confidence: 'unverified', reason: ''};
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const parsed = await readJsonValue(request);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Invalid JSON object.');
  return parsed as Record<string, unknown>;
}

export async function readJsonValue(request: Request): Promise<unknown> {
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
  try { return JSON.parse(new TextDecoder().decode(bytes)) as unknown; }
  catch { throw new HttpError(400, 'Invalid JSON object.'); }
}

export function json(value: unknown, status = 200): Response {
  return Response.json(value, {status, headers: {'Cache-Control': 'no-store'}});
}

export const MESSAGE_SELECT = `SELECT m.*,
  (SELECT COUNT(*) FROM events e WHERE e.message_id=m.id AND e.kind='open' AND e.confidence IN ('unverified','proxy','provider')) AS opens,
  (SELECT COUNT(*) FROM events e WHERE e.message_id=m.id AND e.kind='click' AND e.confidence IN ('unverified','provider')) AS clicks,
  (SELECT COUNT(*) FROM events e WHERE e.message_id=m.id AND e.confidence='automated') AS automated,
  (SELECT COUNT(*) FROM events e WHERE e.message_id=m.id AND e.confidence='preview') AS previews,
  (SELECT MAX(occurred_at) FROM events e WHERE e.message_id=m.id AND e.confidence NOT IN ('preview','automated')) AS last_activity_at,
  (SELECT kind FROM events e WHERE e.message_id=m.id AND e.kind IN ('delivered','bounce','spam','reject','unsubscribe') ORDER BY occurred_at DESC, rowid DESC LIMIT 1) AS delivery_status,
  EXISTS(SELECT 1 FROM suppressions s WHERE s.recipient=m.recipient) AS suppressed
  FROM messages m`;

export interface Message {
  id: string; owner: string; recipient: string; company: string; subject: string;
  source: 'gmail' | 'smtp2go'; status: 'prepared' | 'active' | 'replied' | 'archived';
  created_at: number; sent_at: number | null; follow_up_at: number | null;
  pixel_token: string; unsubscribe_token: string; provider_id: string | null; tracking_enabled: number; gmail_thread_id: string | null;
}
