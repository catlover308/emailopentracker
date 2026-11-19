import { createRemoteJWKSet, jwtVerify } from 'jose';
import { HttpError, digest } from './core';

// Generated bindings supply public production identifiers. Optional fields also
// support isolated test environments; the webhook credential is secret-only.
export type RuntimeEnv = { [K in keyof Env]: Env[K] extends string ? string : Env[K] } & {
  GOOGLE_ADDON_AUDIENCE?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  SMTP2GO_WEBHOOK_SECRET?: string;
  ALLOWED_SENDERS?: string;
  TRACKED_LINK_HOSTS?: string;
  TRACKING_ORIGIN?: string;
  /** Set by `npm run deploy` from git. Missing for a plain `wrangler deploy`. */
  GIT_COMMIT?: string;
  CF_VERSION_METADATA?: {id: string, tag: string, timestamp: string};
};

export function localDevelopment(request: Request, env: RuntimeEnv): boolean {
  const url = new URL(request.url);
  return env.APP_ENV === 'development' && url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

// Owners come from ALLOWED_SENDERS; other administrators hold the admin role in team_members.
export type User = {email: string; kind: 'local' | 'addon' | 'access' | 'token'; admin: boolean; owner: boolean};
const localUser = (env: RuntimeEnv): User => ({email: `preview@${env.ALLOWED_DOMAIN}`, kind: 'local', admin: true, owner: true});

export const TOKEN_PREFIX = 'otr_';

// Personal access tokens authenticate the MCP endpoint only. The owner must
// still be an approved account, so removing a teammate revokes their tokens.
export async function authenticateToken(request: Request, env: RuntimeEnv): Promise<User> {
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!bearer) {
    if (localDevelopment(request, env)) return localUser(env);
    throw new HttpError(401, 'Send an access token created on the team dashboard.');
  }
  if (!bearer.startsWith(TOKEN_PREFIX) || bearer.length > 200) throw new HttpError(401, 'Invalid access token.');
  const row = await env.DB.prepare('SELECT id, owner FROM api_tokens WHERE token_hash=?').bind(await digest(bearer)).first<{id: string; owner: string}>();
  if (!row) throw new HttpError(401, 'Invalid access token.');
  let owner: Account;
  try { owner = await account(row.owner, env); }
  catch { throw new HttpError(401, 'This token’s account no longer has team access.'); }
  // One write a minute at most, however busy the client is.
  await env.DB.prepare('UPDATE api_tokens SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at < ?)').bind(Date.now(), row.id, Date.now() - 60000).run();
  return {...owner, kind: 'token'};
}

export async function authenticate(request: Request, env: RuntimeEnv): Promise<User> {
  if (localDevelopment(request, env)) return localUser(env);
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  try {
    if (bearer && env.GOOGLE_ADDON_AUDIENCE) {
      const {payload} = await jwtVerify(bearer,
        createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
        {issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: env.GOOGLE_ADDON_AUDIENCE, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub']});
      if (payload.email_verified !== true || payload.hd !== env.ALLOWED_DOMAIN || typeof payload.sub !== 'string') throw new Error();
      return {...await account(payload.email, env), kind: 'addon'};
    }
    const assertion = request.headers.get('Cf-Access-Jwt-Assertion') ||
      request.headers.get('cookie')?.match(/(?:^|;\s*)CF_Authorization=([^;]+)/)?.[1];
    if (assertion && env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
      if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN)) throw new Error();
      const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
      const {payload} = await jwtVerify(assertion,
        createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)),
        {issuer, audience: env.ACCESS_AUD, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'email']});
      return {...await account(payload.email, env), kind: 'access'};
    }
  } catch { throw new HttpError(401, 'Sign in with your team Google Workspace account.'); }
  throw new HttpError(401, 'Team authentication is not configured or your session has expired.');
}

// ALLOWED_SENDERS lists the owners: administrators that the dashboard cannot
// remove. Everyone else is a row in team_members, as a member or administrator.
export function ownerList(env: RuntimeEnv): string[] {
  return (env.ALLOWED_SENDERS || '').split(',').map(address => address.trim().toLowerCase()).filter(Boolean);
}

type Account = {email: string; admin: boolean; owner: boolean};
async function account(value: unknown, env: RuntimeEnv): Promise<Account> {
  if (typeof value !== 'string' || !value.toLowerCase().endsWith(`@${env.ALLOWED_DOMAIN}`) || value.includes(' ')) throw new Error();
  const email = value.toLowerCase();
  if (ownerList(env).includes(email)) return {email, admin: true, owner: true};
  const member = await env.DB.prepare('SELECT role FROM team_members WHERE email=?').bind(email).first<{role: string}>();
  if (!member) throw new Error();
  return {email, admin: member.role === 'admin', owner: false};
}

export async function webhookAuthorized(request: Request, env: RuntimeEnv): Promise<boolean> {
  const provided = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!provided || !env.SMTP2GO_WEBHOOK_SECRET || env.SMTP2GO_WEBHOOK_SECRET.length < 32) return false;
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(env.SMTP2GO_WEBHOOK_SECRET))
  ]);
  return crypto.subtle.timingSafeEqual(actual, expected);
}
