import { createRemoteJWKSet, jwtVerify } from 'jose';
import { HttpError } from './core';

// Generated bindings supply public production identifiers. Optional fields also
// support isolated test environments; the webhook credential is secret-only.
export type RuntimeEnv = { [K in keyof Env]: Env[K] extends string ? string : Env[K] } & {
  GOOGLE_ADDON_AUDIENCE?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  SMTP2GO_WEBHOOK_SECRET?: string;
  ALLOWED_SENDERS?: string;
  TRACKED_LINK_HOSTS?: string;
};

export function localDevelopment(request: Request, env: RuntimeEnv): boolean {
  const url = new URL(request.url);
  return env.APP_ENV === 'development' && url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

export async function authenticate(request: Request, env: RuntimeEnv): Promise<{email: string; kind: 'local' | 'addon' | 'access'; admin: boolean}> {
  if (localDevelopment(request, env)) return {email: `preview@${env.ALLOWED_DOMAIN}`, kind: 'local', admin: true};
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  try {
    if (bearer && env.GOOGLE_ADDON_AUDIENCE) {
      const {payload} = await jwtVerify(bearer,
        createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
        {issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: env.GOOGLE_ADDON_AUDIENCE, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub']});
      if (payload.email_verified !== true || payload.hd !== env.ALLOWED_DOMAIN || typeof payload.sub !== 'string') throw new Error();
      const userEmail = await checkedEmail(payload.email, env);
      return {email: userEmail, kind: 'addon', admin: isAdmin(userEmail, env)};
    }
    const assertion = request.headers.get('Cf-Access-Jwt-Assertion') ||
      request.headers.get('cookie')?.match(/(?:^|;\s*)CF_Authorization=([^;]+)/)?.[1];
    if (assertion && env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
      if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN)) throw new Error();
      const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
      const {payload} = await jwtVerify(assertion,
        createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)),
        {issuer, audience: env.ACCESS_AUD, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'email']});
      const userEmail = await checkedEmail(payload.email, env);
      return {email: userEmail, kind: 'access', admin: isAdmin(userEmail, env)};
    }
  } catch { throw new HttpError(401, 'Sign in with your team Google Workspace account.'); }
  throw new HttpError(401, 'Team authentication is not configured or your session has expired.');
}

// ALLOWED_SENDERS lists the administrators. They manage the team_members table,
// which holds every other approved account.
function adminList(env: RuntimeEnv): string[] {
  return (env.ALLOWED_SENDERS || '').split(',').map(address => address.trim().toLowerCase());
}

function isAdmin(email: string, env: RuntimeEnv): boolean {
  return adminList(env).includes(email);
}

async function checkedEmail(value: unknown, env: RuntimeEnv): Promise<string> {
  if (typeof value !== 'string' || !value.toLowerCase().endsWith(`@${env.ALLOWED_DOMAIN}`) || value.includes(' ')) throw new Error();
  const normalized = value.toLowerCase();
  if (isAdmin(normalized, env)) return normalized;
  if (!await env.DB.prepare('SELECT 1 FROM team_members WHERE email=?').bind(normalized).first()) throw new Error();
  return normalized;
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
