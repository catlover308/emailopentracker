# 11096 Outreach

Cloudflare Worker (TypeScript, D1, static assets) plus a Gmail compose add-on for Team 11096 sponsor email tracking. README.md is the full reference; this file is the short version for picking the work back up.

## Layout

- `src/index.ts` routing, tracking pixel/redirect/opt-out, messages, tokens, SMTP2GO webhook
- `src/auth.ts` identity: Google add-on ID token, Cloudflare Access JWT, `otr_` tokens for `/mcp`
- `src/admin.ts` team roles, dashboard settings, all-token list, service overview, audit log, daily cleanup
- `src/mcp.ts` stateless MCP server (tools only)
- `src/core.ts` validation and shared helpers
- `public/` dashboard (plain HTML/CSS/JS, no build step, strict CSP: no inline styles or scripts)
- `addon/` Apps Script source, pasted by hand into the Apps Script project (no clasp)
- `migrations/` D1 migrations; `tests/` node:test against Miniflare

## Commands

```sh
npm run check        # tsc
npm test             # builds dist/worker.js, runs all tests
npm run db:local     # apply migrations to the local D1
npm run dev          # http://127.0.0.1:8787, signed in as a local owner
npm run deploy       # wrangler deploy, stamping the git commit shown in the dashboard
npm run deploy:check # wrangler dry run
```

## Deploying

1. `npm run check && npm test`
2. `npx wrangler d1 migrations apply DB --remote` (always before the Worker that needs them)
3. `npm run deploy` (not bare `wrangler deploy`: it passes `GIT_COMMIT`, shown with Cloudflare's version ID and upload time at the bottom of How tracking works)
4. From outside: `/health` is 200, `/api/me` is 401, `/team/` redirects to the Access login, `https://sponsor.frc11096.org/` still serves the sponsor site.

New test files must add each new migration to the migration list in `tests/*.test.mjs`.

## Rules that are easy to break

- Owners are the addresses in `ALLOWED_SENDERS` (wrangler.jsonc). They are always administrators and are not rows in `team_members`. Everyone else is a `team_members` row with role `member` or `admin`.
- Only the sender can change a conversation. The one exception: from the dashboard API an administrator may archive it or turn its tracking off. `/mcp` never gets that override.
- Settings saved in the dashboard (`settings` table: `link_hosts`, `retention_days`) override the wrangler defaults.
- Tracking URLs are issued on `sponsor.frc11096.org` (`/l/`, `/i/`, `/u/` only); the same paths on `outreach.frc11096.org` must keep working for old emails.
- The app never sends email and stores no message bodies, IPs or user agents. The add-on reads Gmail (`gmail.readonly`, `gmail.compose`) to track whole drafts and detect sending, replies and bounces, but sends the service only IDs, times and kinds. `tests/addon.test.mjs` forbids send/delete/modify calls.
- Signals within 3 minutes of `sent_at` are flagged automated. Requests before sending is known are `preview` with a `held` class, restored when the add-on reports an earlier send time.
- Administrative changes write an `audit_log` row.

## Open items (as of 2026-11-16)

- The Cloudflare Access policy for `/team` allows only the owner. Until it allows all `@frc11096.org` addresses, people added under Team access cannot open the dashboard (add-on and tokens work).
- `addon/Code.gs` and `addon/appsscript.json` in the repo are newer than the Apps Script project until pasted in. The new version needs re-authorization (Gmail read and compose scopes) and the Gmail advanced service. Hourly triggers and `ScriptApp.getIdentityToken()` from a trigger are unverified in production.
- The signed-in production dashboard (Team access, Settings) was verified locally only, not in production.
