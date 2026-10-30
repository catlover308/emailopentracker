# 11096 Outreach

A Gmail compose add-on and first-party email tracking service for Team 11096 sponsor outreach. Canonical repository: [catlover308/emailopentracker](https://github.com/catlover308/emailopentracker) (private).

The [security and deliverability audit](docs/security-deliverability-audit.md) records the hardening, verified authentication, and remaining administrator action.

The owner pilot is live at [outreach.frc11096.org/team/](https://outreach.frc11096.org/team/). The [11096 Outreach Apps Script project](https://script.google.com/home/projects/1OVZNJtsqbyHuFYf8Qptlb-5Z4wuuioxOHRryqB9Ky6EfCIuqqr9_5wGb/edit) is installed as an unpublished Gmail add-on for `brycel@frc11096.org`. Production D1 storage, Google ID-token authentication, and owner-only Cloudflare Access dashboard authentication are configured. The received-message test verified Gmail preserved the pixel and redirect links; loading the received image generated a proxy-labeled open, and a recipient link click reached the sponsor packet and recorded activity. See the [account audit](docs/account-permissions.md).

## Use

Compose normally in Gmail with one or more To recipients and no Cc/Bcc. Open the compose add-ons menu and select **Track sponsor email**. Enter an internal message label and prepare tracking. Then press the individual insert buttons you want, each of which is optional and adds one item: **Insert link at cursor** (needs link text and an https URL), **Insert open-tracking pixel** (rich text mode only), and, under **More options**, the email-preferences button (single-recipient emails only). Nothing is inserted automatically. With several To recipients, the record is labelled `[Group of N]` and opens and clicks cannot be attributed to a person; every address is checked against the do-not-contact list. Gmail closes the popup after each insertion. To insert another link into the same draft, reopen the add-on and explicitly select **Continue: [message label]**, then use the individual link-at-cursor action. Check the label carefully when multiple drafts share a recipient. The message label does not change the subject. Existing links are not silently rewritten.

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

Tests use an isolated in-memory Miniflare/D1 instance, not the preview database or any production provider. They cover request authentication, CSRF, registration idempotency, pixel/cache behavior, scanner/proxy classification, redirect safety, opt-outs, ownership, SMTP2GO webhook import, retention, and recipient validation in the add-on. Live verification covers owner installation/OAuth, authenticated message registration, explicit draft continuation, combined markup insertion, normal Gmail sending, receipt at a controlled inbox, proxy-labeled pixel activity, link activity, follow-up dates, manual reply recording, recipient opt-out confirmation, and archive behavior. Opening the preference page alone did not suppress the address; confirmation added it to the do-not-contact list and disabled tracking. Links still redirected after opt-out/archive without adding another click. The real browser test also found and fixed a form-origin failure: the preference document now uses `Referrer-Policy: same-origin`, preserving origin checks without exposing its capability URL cross-origin. Gmail initially blocked external images in the test inbox; opening an email alone therefore produced no open until images were explicitly displayed. Provider events remain covered by isolated tests, not a live SMTP2GO connection.

## Deployment

The deployed hostname is `outreach.frc11096.org`, bound only to this separate Worker. The team's apex/www site remains bound to `frc11096-site`. Production resource IDs and public OAuth/Access audience identifiers are in `wrangler.jsonc`; they are not credentials.

For an equivalent deployment, create a dedicated D1 database, set its ID, apply `wrangler d1 migrations apply DB --remote`, and configure a custom-domain route. The owner pilot's D1 database is `frc11096-outreach`. Keep `APP_ENV=production`, `workers_dev=false`, and preview URLs disabled.

Configure a Cloudflare Access application for **only `/team` and its descendants**, with an allow policy restricted to intended accounts. The current pilot permits only the owner account. Set the public `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` values in Wrangler configuration. Enable HttpOnly cookies and leave cookie path enforcement off so the session cookie can reach `/api/*`. The Worker verifies JWT signatures, issuer, audience, expiry, and email domain, and also authenticates every dashboard asset. The root redirects to `/team/`.

Tracking routes (`/i/*`, `/l/*`), preference confirmation (`/u/*`), branding, health, and the webhook receiver must be reachable without an Access login. `/api/*` also reaches the Worker directly, where a valid Google add-on ID token or signed Access session is required. No broad hostname bypass is needed. Set `GOOGLE_ADDON_AUDIENCE` to the Apps Script OAuth client ID. The Worker validates Google signatures, required expiry/issued-at/subject claims, audience, verified email, hosted domain, and the explicit `ALLOWED_SENDERS` allowlist; no Google refresh token is stored. Keep that allowlist aligned with the Access policy when adding a teammate.

Run `npm run check`, `npm test`, and `npm run deploy:check`, then deploy with Wrangler. Verify the unauthenticated API returns 401, `/team/` requests login, and public tracking URLs do not redirect into login. After installing the Gmail add-on, send one controlled test message and inspect the actual received markup and resulting signals.

`TRACKED_LINK_HOSTS` is a comma-separated list of exact destination hosts, or `*` to allow any public HTTPS host (the current owner-pilot setting). Credentials, custom ports, localhost/IP addresses, nested tracking links and deceptive URL labels are rejected either way; existing links retain their stored targets.

SMTP2GO remains optional and unconfigured in the owner pilot. To activate its receiver, create a random 32+ character bearer token and store it as the `SMTP2GO_WEBHOOK_SECRET` Worker secret, then configure that Authorization header and JSON events in SMTP2GO. A working webhook alone does not route Gmail mail through the provider.

Never put credentials in URLs, source, browser JavaScript, Git, or command arguments. Public tracking URLs contain random UUID capabilities with no recipient address embedded in them.

## Gmail add-on installation

The source is `addon/Code.gs` and `addon/appsscript.json`. The manifest is scoped to executing the add-on, interactive compose actions, current draft recipient metadata, external requests, and Google identity. It does not request mailbox-wide read access, standalone `gmail.send`, or offline access, and no mailbox password is required. Google's narrower add-on compose scope nevertheless permits managing drafts and sending emails when interacting with the add-on. This implementation only inserts content; it contains no send operation. The Google permission screen must be reviewed with that distinction in mind.

For a small initial team, an unpublished test deployment is the simplest native path **if organization policy permits it**. Google's instructions require script editor access for installers and the same domain as the script owner. Giving testers editor access also lets them modify the add-on code; that tradeoff makes this suitable for a small trusted test group, not broad deployment.

1. Sign in to Apps Script as the team account. Create a standalone project named **11096 Outreach** and copy the two source files. Enable manifest display in project settings to edit `appsscript.json`.
2. Keep `API_BASE_URL` at the default `https://outreach.frc11096.org`. If changing hosts, update the Apps Script source, URL allowlists, logo URL, Worker public origin, and Access rules together. No user-editable arbitrary backend endpoint is supported.
3. Under **Deploy → Test deployments**, select the Google Workspace add-on type and install for the owner. Authorization must be completed by the account holder. If Google or Workspace policy blocks an installation/scope, record the exact restriction rather than assuming administrator privileges solve it.
4. Reload Gmail, open a draft with one To recipient, and use **Track sponsor email** from the compose add-ons menu. Verify insertion in a received controlled test message before real outreach.
5. Additional same-domain testers need editor access to the script and must install their own test deployment. Do not grant that access implicitly. A distributed release instead requires the appropriate standard Google Cloud project, Marketplace setup, and organization permissions.

The add-on uses a fresh UUID for each new tracking preparation, requires explicit selection to continue a prepared record, and rechecks recipients before each insertion; it never stores one global “current draft” that can cross-contaminate simultaneous compose windows. Gmail may still load its own inserted pixel after activation, and it may strip or transform inserted markup. A native add-on cannot perfectly distinguish those loads from recipient requests.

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
