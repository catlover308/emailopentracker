# 11096 Outreach

A Gmail compose add-on and first-party email tracking service for Team 11096 sponsor outreach. Canonical repository: [catlover308/emailopentracker](https://github.com/catlover308/emailopentracker) (private).

The first version is implemented locally. The [11096 Outreach Apps Script project](https://script.google.com/home/projects/1OVZNJtsqbyHuFYf8Qptlb-5Z4wuuioxOHRryqB9Ky6EfCIuqqr9_5wGb/edit) is installed as an unpublished Gmail add-on for `brycel@frc11096.org`, and the account holder's approved OAuth scopes have been granted. Its homepage and recipient-aware compose card render in Gmail. The production database, custom domain, and backend Google authentication configuration have not been provisioned; the homepage currently reports a DNS error for `outreach.frc11096.org`. See the [current account audit](docs/account-permissions.md).

## Use

Compose normally in Gmail with exactly one To recipient and no Cc/Bcc. Open the compose add-ons menu and select **Track sponsor email**. Enter an internal message label, prepare tracking, insert the transparent pixel once, and insert tracked links at the cursor. The message label does not change the subject. Existing links are not silently rewritten.

Send using Gmail's normal Send button. Then open the add-on home screen and select **I sent this in Gmail** to activate tracking. The add-on has no send interceptor or Sent Mail access: sent and replied statuses are manually recorded. Image requests before activation appear as draft previews and are excluded from totals. Requests made between sending and activation are also excluded. Do not reuse a tracking pixel/link in another email or forward; attribution follows the original opaque token, not a verified reader. Changing the recipient after insertion cannot be detected at send time.

The dashboard supports team-wide message search, an activity timeline, follow-up dates, manual reply records, archiving, tracking disablement, and a persistent do-not-contact list. It lists the latest 500 message records and 200 events per detail view. Follow-up dates are a queue, not automated sends or scheduled reminders.

Recipients see ordinary link text and no tracking badge. The actual first-party redirect URL is visible on hover and inspection. Pixel requests and redirect links remain detectable by email clients and privacy tools. Tracking is visually unobtrusive, not invisible to inspection.

## Local development

Use a current Node.js version compatible with Wrangler (this build was checked with Node 26).

```sh
npm ci
npm run types
npm run db:local
npm run dev
```

Open the printed loopback URL, normally `http://127.0.0.1:8787`. The explicit local banner indicates that the dashboard uses a development identity and no Google sign-in. This bypass requires both `APP_ENV=development` and an HTTP loopback host; production defaults to fail-closed authentication. Never deploy the development override.

The **Try an example** button makes one fictional local record for `sponsor@example.com`, activates it, and loads its pixel. It sends no email. The backend has no email-sending endpoint. Local data lives in ignored `.wrangler/` storage.

```sh
npm run check
npm test
npm run deploy:check
```

Tests use an isolated in-memory Miniflare/D1 instance, not the preview database or any production provider. They cover request authentication, CSRF, registration idempotency, pixel/cache behavior, scanner/proxy classification, redirect safety, opt-outs, ownership, SMTP2GO webhook import, retention, and recipient validation in the add-on. Live Gmail test installation, OAuth authorization, homepage rendering, and the compose card's detection of one draft recipient have also been verified in the owner account. Tracking registration, markup insertion, and signals from an actually received email remain end-to-end verification gates after backend deployment. No email was sent during the account/setup checks.

## Deployment

The intended hostname is `outreach.frc11096.org`. This is a separate Worker; it does not replace the team's apex/www website. `wrangler.jsonc` intentionally has no live route and contains a placeholder D1 ID, so deployment requires explicit configuration.

1. Verify that the team account can open Apps Script, create/edit scripts, and install an unpublished test deployment. Verify any required Google Cloud project and OAuth permissions separately. Opening a dashboard alone does not prove installation or scope authorization is permitted. See [the account audit](docs/account-permissions.md).
2. Create a D1 database with `npx wrangler d1 create frc11096-outreach`. Put its returned ID in `wrangler.jsonc`; apply migrations with `npx wrangler d1 migrations apply DB --remote`.
3. Configure a Cloudflare Access application using Google login and an allow policy restricted to intended `frc11096.org` team accounts. Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` via Wrangler secrets. The Worker verifies JWT signatures, issuer, audience, expiry, and email domain; it never trusts the email header alone.
4. Keep `/i/*`, `/l/*`, `/u/*`, `/webhooks/smtp2go`, `/health`, `/brand.svg`, and `/brand.png` accessible without an Access login. Add an Access bypass for `/api/*` so Apps Script requests reach the Worker. **The API still requires a valid Google add-on ID token or Access JWT in Worker code**. UI/assets remain behind Access. Verify these path rules before sending tracked mail; a login page in place of a pixel defeats tracking.
5. Set `GOOGLE_ADDON_AUDIENCE` to the ID-token audience belonging to the Apps Script project's OAuth client. This is not a refresh token or service-account key. Use `ScriptApp.getIdentityToken()` only inside Apps Script; inspect only the decoded `aud` value, never print or copy the whole token. The Worker requires a verified Google signature, matching audience, verified email, and matching hosted domain.
6. If using SMTP2GO, generate a random 32+ character webhook bearer token, store it as `SMTP2GO_WEBHOOK_SECRET`, and configure that exact Authorization header in SMTP2GO. No SMTP2GO API key is needed by this receiver. Follow the provider setup below.
7. Run the checks and dry run. Add the custom-domain route `{"pattern":"outreach.frc11096.org","custom_domain":true}` to `routes` only when ready to publish, then deploy with Wrangler. Verify the root requires team login while tracking/redirect routes do not.
8. Install the Gmail add-on for the owner and test with an email sent to a mailbox the team controls. Only an actual received message verifies that Gmail preserved the inserted external pixel and link. Opening the message, clicking the link, and confirming the resulting dashboard events is the remaining end-to-end gate.

Production secret names are listed in `.dev.vars.example`. Never put credentials in URLs, source, browser JavaScript, Git, or command arguments. Do not enable a global Access bypass for the hostname. The application's public tracking URLs contain random UUID capabilities with no recipient email embedded in them.

## Gmail add-on installation

The source is `addon/Code.gs` and `addon/appsscript.json`. The manifest is scoped to executing the add-on, interactive compose actions, current draft recipient metadata, external requests, and Google identity. It does not request mailbox-wide read access, standalone `gmail.send`, or offline access, and no mailbox password is required. Google's narrower add-on compose scope nevertheless permits managing drafts and sending emails when interacting with the add-on. This implementation only inserts content; it contains no send operation. The Google permission screen must be reviewed with that distinction in mind.

For a small initial team, an unpublished test deployment is the simplest native path **if organization policy permits it**. Google's instructions require script editor access for installers and the same domain as the script owner. Giving testers editor access also lets them modify the add-on code; that tradeoff makes this suitable for a small trusted test group, not broad deployment.

1. Sign in to Apps Script as the team account. Create a standalone project named **11096 Outreach** and copy the two source files. Enable manifest display in project settings to edit `appsscript.json`.
2. Keep `API_BASE_URL` at the default `https://outreach.frc11096.org`. If changing hosts, update the Apps Script source, URL allowlists, logo URL, Worker public origin, and Access rules together. No user-editable arbitrary backend endpoint is supported.
3. Under **Deploy → Test deployments**, select the Google Workspace add-on type and install for the owner. Authorization must be completed by the account holder. If Google or Workspace policy blocks an installation/scope, record the exact restriction rather than assuming administrator privileges solve it.
4. Reload Gmail, open a draft with one To recipient, and use **Track sponsor email** from the compose add-ons menu. Verify insertion in a received controlled test message before real outreach.
5. Additional same-domain testers need editor access to the script and must install their own test deployment. Do not grant that access implicitly. A distributed release instead requires the appropriate standard Google Cloud project, Marketplace setup, and organization permissions.

The add-on uses one UUID per compose card and explicitly rechecks recipients before each insertion; it never stores one global “current draft” that can cross-contaminate simultaneous compose windows. Gmail may still load its own inserted pixel after activation, and it may strip or transform inserted markup. A native add-on cannot perfectly distinguish those loads from recipient requests.

## SMTP2GO event support

`POST /webhooks/smtp2go` accepts the provider's single-event JSON format with a configured `Authorization: Bearer …` header. Enable JSON output and include `event`, `time`, `email_id`, `from_address`, `rcpt`, and `subject`. `time` can be an ISO timestamp or numeric Unix seconds. Supported events: processed, delivered, open, click, bounce, spam, unsubscribe, resubscribe, and reject. Senders must belong to the configured team domain.

Events are deduplicated and mapped by the exact provider `email_id` and recipient into separate SMTP2GO records. A hard bounce, spam complaint, or unsubscribe adds the address to the shared suppression list and disables our existing tracking. A resubscribe report does not silently reverse a team suppression. Do not enable both provider open/click rewriting and our pixel/redirects on the same mail without choosing which stream to use: they remain separate records and may measure the same request twice.

Native Gmail emails are not automatically carried by SMTP2GO. Delivery, bounces, and complaint reporting require configuring mail to go through SMTP2GO; no routing or DNS changes are made by this project. Sending through that provider, administrator routing changes, archives, email previews, SMS, billing reports, automatic bounce reading from Gmail, attachments management, and automated follow-up sending are outside this version.

## What the signals mean

An open signal is a request for a 1 × 1 transparent GIF. Gmail image proxies and Apple Mail privacy features can cause false positives or mask repeat opens; image blocking causes false negatives. Known proxy requests are labeled. Known scanner user agents and prefetch headers are separated from totals. The classifier is a heuristic: unknown automation can still appear as an unverified signal. Click signals likewise do not prove human engagement. No read-duration, precise location, or verified-human claim is made.

Repeated requests for a token with the same confidence class are coalesced into one event per minute. This controls noise, so totals are approximate signal counts, not exact open/click counts. Forwarded emails reuse the original tokens. A single-recipient compose rule improves attribution but cannot identify who actually loaded a forwarded email.

The app stores sender/recipient metadata, company, an internal subject label, timestamps, link destinations, classification, and follow-up state. It does not store message bodies, IP addresses, raw user agents, or Gmail access/refresh tokens. Cloudflare and Google may have their own platform request logs; this statement concerns application storage. Every authenticated team user can view the shared records; only the sender can edit their message status or links.

Daily cleanup removes message metadata/events after 180 days. Bare redirect mappings survive without their message association or label, keeping old links usable. These retained destinations can themselves contain whatever query parameters were present in the original URL. Suppressions persist. Archiving disables tracking but keeps links working. Opt-out GET is inert so scanners cannot unsubscribe someone; the confirmation POST adds the address to the team's do-not-contact list. That list blocks this tool's registration, not manual mail sent outside the tool.

## Primary references

[Google compose UI](https://developers.google.com/workspace/add-ons/gmail/extending-compose-ui), [compose event fields](https://developers.google.com/workspace/add-ons/concepts/event-objects), [unpublished add-on testing](https://developers.google.com/workspace/add-ons/how-tos/testing-workspace-addons), [Apps Script identity tokens](https://developers.google.com/apps-script/reference/script/script-app#getIdentityToken()), [Workspace installation controls](https://knowledge.workspace.google.com/admin/apps/get-started-as-a-marketplace-app-admin), [SMTP2GO tracking limitations](https://support.smtp2go.com/hc/en-gb/articles/360003124714-Open-Tracking), [SMTP2GO webhooks](https://developers.smtp2go.com/docs/webhooks-overview), [webhook authorization settings](https://developers.smtp2go.com/docs/setup-a-webhook), [Workers static assets](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/).
