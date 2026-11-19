# 11096 Outreach

A Gmail compose add-on and first-party email tracking service for Team 11096 sponsor outreach. Canonical repository: [catlover308/emailopentracker](https://github.com/catlover308/emailopentracker) (private).

The [security and deliverability audit](docs/security-deliverability-audit.md) records the hardening, verified authentication, and remaining administrator action.

The owner pilot is live at [outreach.frc11096.org/team/](https://outreach.frc11096.org/team/). The [11096 Outreach Apps Script project](https://script.google.com/home/projects/1OVZNJtsqbyHuFYf8Qptlb-5Z4wuuioxOHRryqB9Ky6EfCIuqqr9_5wGb/edit) is installed as an unpublished Gmail add-on for `brycel@frc11096.org`. Production D1 storage, Google ID-token authentication, and owner-only Cloudflare Access dashboard authentication are configured. The received-message test verified Gmail preserved the pixel and redirect links; loading the received image generated a proxy-labeled open, and a recipient link click reached the sponsor packet and recorded activity. See the [account audit](docs/account-permissions.md).

## Use

The quickest way: write the email in Gmail with one or more To recipients and no Cc/Bcc, close it (it saves as a draft), open **11096 Outreach** in the Gmail side panel and press **Track this draft**. Every link to an approved site becomes a tracked link, keeping its text and formatting, and the open-tracking image is added at the end. Links to other sites, `mailto:` links and the plain-text version are left as they are. The record's label is the email's subject. Then open the draft and send it. Close the draft before pressing the button: an open compose window can save over the change.

To add items one at a time while composing instead, open the compose add-ons menu and select **Track sponsor email**. One card holds everything, and every item is optional:

- **Insert link at cursor** needs link text and a destination (`https://` is added if missing). Tick **Also add open tracking** to insert the invisible image with the link in the same press.
- **Insert open tracking** adds only the image, at the end of the email (rich text mode only).
- Under **More options**, the email-preferences button (single-recipient emails only).

Tracking is registered on the first insert; there is no separate prepare step. Company and label are optional, and a blank label becomes the date (`Email, Nov 16`). This card inserts only what you press; it does not rewrite existing links (use **Track this draft** for that). With several To recipients, the record is labelled `[Group of N]` and signals cannot be attributed to a person; every address is checked against the do-not-contact list.

Gmail closes the panel after each insert. Reopen it to add another item: if tracking was already added for the same recipients, the card asks **Which email is this?** and lists those records beside **A new email**. A record started in the last two hours is preselected; an older one never is, so an abandoned draft cannot silently absorb a new email. Check the choice when several drafts share a recipient.

Send with Gmail's normal Send button. The add-on checks Gmail every hour, and whenever its side panel opens or **Check Gmail now** is pressed:

- **Sent:** it finds the email in Sent by the tracking paths in its body and records the real send time and Gmail thread. **Mark sent** remains as a fallback.
- **Replies:** it reads the headers (never the body) of later messages in that thread. A reply marks the conversation replied. An automatic reply (out of office, `Auto-Submitted` and similar headers) is logged but does not count as a reply. A bounce is logged and the address goes on the do-not-contact list; a delay notice is only logged. Mail from a teammate in the thread is ignored.

Requests that arrive before the email is known to be sent are held as previews. When Gmail shows it went out earlier, the ones after the real send time are counted after all. Requests in the first 3 minutes after sending are flagged and not counted: in practice they are the sender viewing the sent email or the recipient's mail server scanning it. If the hourly trigger is not available in your Google setup, checks happen when the side panel opens; the panel says which. Do not reuse a tracking image or link in another email or forward; attribution follows the original opaque token, not a verified reader. Changing the recipient after insertion cannot be detected at send time.

The dashboard opens on what needs you (follow-ups due, tracking never marked sent, fresh link signals with no follow-up planned), the latest signals, and every conversation with a 14-day signal trail. It supports team-wide search, follow-up presets and snoozing, manual reply records, archiving, stopping tracking, a persistent do-not-contact list (administrators can remove an address), and access tokens for assistants. It lists the latest 500 message records and 200 events per detail view. Follow-up dates are a queue, not automated sends or scheduled reminders.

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

`npm run db:seed` replaces the local database contents with fictional sample conversations (reserved `.example` addresses). The **Add one example** button makes one more fictional record, marks it sent, and loads its pixel. Neither sends email. The backend has no email-sending endpoint. Local data lives in ignored `.wrangler/` storage.

```sh
npm run check
npm test
npm run deploy:check
```

Tests use an isolated in-memory Miniflare/D1 instance, not the preview database or any production provider. They cover roles and team management, dashboard-managed settings, administrator overrides, the tracking hostname (both hosts serve tracking paths, the sponsor host serves nothing else), access tokens, the MCP tools, request authentication, CSRF, registration idempotency, pixel/cache behavior, scanner/proxy classification, redirect safety, opt-outs, ownership, SMTP2GO webhook import, retention, and recipient validation in the add-on. Live verification covers owner installation/OAuth, authenticated message registration, explicit draft continuation, combined markup insertion, normal Gmail sending, receipt at a controlled inbox, proxy-labeled pixel activity, link activity, follow-up dates, manual reply recording, recipient opt-out confirmation, and archive behavior. Opening the preference page alone did not suppress the address; confirmation added it to the do-not-contact list and disabled tracking. Links still redirected after opt-out/archive without adding another click. The real browser test also found and fixed a form-origin failure: the preference document now uses `Referrer-Policy: same-origin`, preserving origin checks without exposing its capability URL cross-origin. Gmail initially blocked external images in the test inbox; opening an email alone therefore produced no open until images were explicitly displayed. Provider events remain covered by isolated tests, not a live SMTP2GO connection.

## Deployment

The deployed hostname is `outreach.frc11096.org`, bound only to this separate Worker. The team's apex/www site remains bound to `frc11096-site`. Production resource IDs and public OAuth/Access audience identifiers are in `wrangler.jsonc`; they are not credentials.

For an equivalent deployment, create a dedicated D1 database, set its ID, apply `wrangler d1 migrations apply DB --remote` (run it again after pulling: `0003_api_tokens` adds the token table, `0004_roles_settings` adds roles, settings and the audit log; apply migrations before deploying the Worker that needs them), and configure a custom-domain route. The owner pilot's D1 database is `frc11096-outreach`. Keep `APP_ENV=production`, `workers_dev=false`, and preview URLs disabled.

Configure a Cloudflare Access application for **only `/team` and its descendants**, with an allow policy restricted to intended accounts. The current pilot permits only the owner account. Set the public `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` values in Wrangler configuration. Enable HttpOnly cookies and leave cookie path enforcement off so the session cookie can reach `/api/*`. The Worker verifies JWT signatures, issuer, audience, expiry, and email domain, and also authenticates every dashboard asset. The root redirects to `/team/`.

Tracking routes (`/i/*`, `/l/*`), preference confirmation (`/u/*`), branding, health, `/mcp`, and the webhook receiver must be reachable without an Access login. `/api/*` also reaches the Worker directly, where a valid Google add-on ID token or signed Access session is required. No broad hostname bypass is needed. Set `GOOGLE_ADDON_AUDIENCE` to the Apps Script OAuth client ID. The Worker validates Google signatures, required expiry/issued-at/subject claims, audience, verified email, hosted domain, and that the account is an owner (`ALLOWED_SENDERS`) or on the team list managed under **Team access**; no Google refresh token is stored.

Run `npm run check`, `npm test`, and `npm run deploy:check`, then deploy with Wrangler. Verify the unauthenticated API returns 401, `/team/` requests login, and public tracking URLs do not redirect into login. After installing the Gmail add-on, send one controlled test message and inspect the actual received markup and resulting signals.

`TRACKED_LINK_HOSTS` is the default for link destinations until an administrator saves **Settings → Link destinations**, which then takes over: a comma-separated list of exact destination hosts, or `*` to allow any public HTTPS host (the current owner-pilot setting). Credentials, custom ports, localhost/IP addresses, nested tracking links (on either hostname) and deceptive URL labels are rejected either way; ordinary sponsor-site pages are valid destinations; existing links retain their stored targets.

SMTP2GO remains optional and unconfigured in the owner pilot. To activate its receiver, create a random 32+ character bearer token and store it as the `SMTP2GO_WEBHOOK_SECRET` Worker secret, then configure that Authorization header and JSON events in SMTP2GO. A working webhook alone does not route Gmail mail through the provider.

Never put credentials in URLs, source, browser JavaScript, Git, or command arguments. Public tracking URLs contain random UUID capabilities with no recipient address embedded in them.

## Administration

Everything below is done on the dashboard; none of it needs a deploy.

- **Team access** (administrators): add one or many `@frc11096.org` addresses as a member or administrator, change a role, or remove someone. Removal ends add-on, dashboard and MCP access and deletes the person's tokens; their conversations stay on record. Each row shows how much the person has tracked and whether they hold tokens. Senders who no longer have access are listed separately.
- **Settings** (administrators): link destinations, record retention (30 to 730 days, default 180), every assistant token on the team with revoke, service status (stored counts, which sign-ins are configured, last cleanup), and the administrator activity log (last 100 changes, kept a year).
- **Conversations**: an administrator can archive or stop tracking a conversation someone else sent. Nothing else about another person's conversation can be changed, and the MCP endpoint never gets this override.

Owners are the accounts in `ALLOWED_SENDERS`. They are always administrators and cannot be changed from the dashboard, so a mistake on the Team page cannot lock the team out. Nobody can change or remove their own access.

Two things remain outside the dashboard. The Cloudflare Access policy in front of `/team` decides who reaches the sign-in at all: to make **Team access** the only list to maintain, set that policy to allow every `@frc11096.org` address; the Worker still refuses anyone who is not an owner or on the team list. And each person installs the Gmail add-on themselves (see below).

## Tracking hostname

New pixels, redirect links and preference links are issued on `TRACKING_ORIGIN` (`https://sponsor.frc11096.org`), the sponsor site's hostname. The dashboard, API, MCP endpoint and add-on stay on `PUBLIC_ORIGIN` (`https://outreach.frc11096.org`).

Three path routes (`sponsor.frc11096.org/l/*`, `/i/*`, `/u/*`) send only those paths to this Worker; a path route takes precedence over the sponsor site's own binding, and every other path still reaches the sponsor site. The Worker answers 404 for anything else on that hostname. The sponsor hostname must stay proxied through Cloudflare, and the sponsor site must not use those three path prefixes itself.

Nothing issued earlier changes. Tokens are host-independent and `outreach.frc11096.org` keeps serving `/l/`, `/i/` and `/u/`, so emails sent before the move keep working and keep counting. Keep that hostname bound for as long as old emails matter. To move back, delete `TRACKING_ORIGIN`; leave the routes in place so links issued on the sponsor hostname survive.

## MCP server

`POST https://outreach.frc11096.org/mcp` is a stateless Model Context Protocol server (Streamable HTTP, JSON responses). Create a personal access token on the dashboard under **Assistants**; it is shown once and stored only as a SHA-256 digest. For Claude Code:

```sh
claude mcp add --transport http outreach https://outreach.frc11096.org/mcp --header "Authorization: Bearer otr_..."
```

A token acts as its owner: it reads the shared team records and can change only that person's conversations. Tools: `list_conversations`, `get_conversation`, `list_follow_ups`, `recent_activity`, `prepare_tracked_email`, `add_tracked_link`, `update_conversation` (sent, replied, archived, follow-up date, stop tracking), `list_do_not_contact`, `add_do_not_contact`. There is no send tool; the server returns HTML for a client to place in an email it sends some other way. Tokens cannot create tokens or reach `/api/*`. Removing a teammate deletes their tokens, and a token whose owner is no longer approved is refused. `/mcp` is outside the Access-protected `/team` path and is authenticated by the Worker.

## What the labels mean

The dashboard's **How tracking works** page lists every conversation status, timeline entry and confidence label, and says which ones count toward opens and clicks. The **What these mean** link beside a conversation's timeline opens it. The bottom of that page shows the running version: the git commit (stamped by `npm run deploy`), Cloudflare's version ID and when it was deployed.

## Gmail add-on installation

The source is `addon/Code.gs` and `addon/appsscript.json`. The manifest requests the add-on and compose scopes, Google identity, external requests to the tracking service, `gmail.readonly` (to find sent emails and read reply headers), `gmail.compose` (to rewrite a draft for **Track this draft**), and `script.scriptapp` (for the hourly check). It uses the Gmail advanced service (enable it if Apps Script asks). It does not request `gmail.send`, `gmail.modify` or full mailbox access. `gmail.compose` could technically send a draft; the code contains no send, delete or modify call, and a test enforces that. No message content is sent to the tracking service: it receives Gmail IDs, times and the kind of thing found. The Google permission screen will now say the add-on can read email; that is what these features need.

For a small initial team, an unpublished test deployment is the simplest native path **if organization policy permits it**. Google's instructions require script editor access for installers and the same domain as the script owner. Giving testers editor access also lets them modify the add-on code; that tradeoff makes this suitable for a small trusted test group, not broad deployment.

1. Sign in to Apps Script as the team account. Create a standalone project named **11096 Outreach** and copy the two source files. Enable manifest display in project settings to edit `appsscript.json`.
2. Keep `API_BASE_URL` at the default `https://outreach.frc11096.org`. If changing hosts, update the Apps Script source, URL allowlists, logo URL, Worker public origin, and Access rules together. No user-editable arbitrary backend endpoint is supported.
3. Under **Deploy → Test deployments**, select the Google Workspace add-on type and install for the owner. Authorization must be completed by the account holder. If Google or Workspace policy blocks an installation/scope, record the exact restriction rather than assuming administrator privileges solve it.
4. Reload Gmail and open the side panel once so it can set up its hourly check. Then save a draft with one To recipient and press **Track this draft**, or use **Track sponsor email** from the compose add-ons menu. Verify insertion in a received controlled test message before real outreach.
5. Additional same-domain testers need editor access to the script and must install their own test deployment. Do not grant that access implicitly. A distributed release instead requires the appropriate standard Google Cloud project, Marketplace setup, and organization permissions.

The add-on uses a fresh UUID for each new tracking preparation, requires explicit selection to continue a prepared record, and rechecks recipients before each insertion; it never stores one global “current draft” that can cross-contaminate simultaneous compose windows. Gmail may still load its own inserted pixel after activation, and it may strip or transform inserted markup. A native add-on cannot perfectly distinguish those loads from recipient requests.

## SMTP2GO event support

`POST /webhooks/smtp2go` accepts the provider's single-event JSON format with a configured `Authorization: Bearer …` header. Enable JSON output and include `event`, `time`, `email_id`, `from_address`, `rcpt`, and `subject`. `time` can be an ISO timestamp or numeric Unix seconds. Supported events: processed, delivered, open, click, bounce, spam, unsubscribe, resubscribe, and reject. Senders must belong to the configured team domain.

Events are deduplicated and mapped by the exact provider `email_id` and recipient into separate SMTP2GO records. A hard bounce, spam complaint, or unsubscribe adds the address to the shared suppression list and disables our existing tracking. A resubscribe report does not silently reverse a team suppression. Do not enable both provider open/click rewriting and our pixel/redirects on the same mail without choosing which stream to use: they remain separate records and may measure the same request twice.

Native Gmail emails are not automatically carried by SMTP2GO. Delivery, bounces, and complaint reporting require configuring mail to go through SMTP2GO; no routing or DNS changes are made by this project. Sending through that provider, administrator routing changes, archives, email previews, SMS, billing reports, automatic bounce reading from Gmail, attachments management, and automated follow-up sending are outside this version.

## What the signals mean

An open signal is a request for a 1 × 1 transparent GIF. Gmail image proxies and Apple Mail privacy features can cause false positives or mask repeat opens; image blocking causes false negatives. Each request is classified, and anything automated is kept out of totals with a short reason in the conversation timeline. Automated means a prefetch header, a Cloudflare-verified bot, a missing or scanner user agent, a request from a server-hosting network (AWS, Google Cloud, DigitalOcean and similar; Cloudflare supplies the network, which is read and never stored), Apple Mail Privacy Protection (Apple's network or its bare `Mozilla/5.0` user agent, which loads images on delivery whether or not mail is read), an image request that does not accept images, or a burst: the image and other tracked links of one email requested within 3 seconds, which scanners do and people do not. A request naming the Gmail or Yahoo image proxy must come from that provider's network or it is treated as automated. SMTP2GO open and click events go through the same user-agent checks. Microsoft's network is not treated as automated because Outlook clients load images from it, so some Microsoft Defender scans can still count. The sender's own view of the email in Gmail goes through the same Gmail proxy as a recipient's and cannot be told apart. The classifier is a heuristic: unknown automation can still appear as an unverified signal. Click signals likewise do not prove human engagement. No read-duration, precise location, or verified-human claim is made.

Repeated requests for a token with the same confidence class are coalesced into one event per minute. This controls noise, so totals are approximate signal counts, not exact open/click counts. Forwarded emails reuse the original tokens. A single-recipient compose rule improves attribution but cannot identify who actually loaded a forwarded email.

The app stores sender/recipient metadata, company, an internal subject label, timestamps, link destinations, classification, and follow-up state. It does not store message bodies, IP addresses, raw user agents, or Gmail access/refresh tokens. The add-on reads Gmail inside the sender's own Google account; the service stores only the Gmail thread ID of each tracked email and what was found (sent, replied, automatic reply, bounce, delay). Cloudflare and Google may have their own platform request logs; this statement concerns application storage. Every authenticated team user can view the shared records; only the sender can edit their message status or links, except that an administrator can archive a teammate's conversation or stop its tracking.

Daily cleanup removes message metadata/events after the retention period (180 days unless changed under Settings). Bare redirect mappings survive without their message association or label, keeping old links usable. These retained destinations can themselves contain whatever query parameters were present in the original URL. Suppressions persist. Archiving disables tracking but keeps links working. Opt-out GET is inert so scanners cannot unsubscribe someone; the confirmation POST adds the address to the team's do-not-contact list. That list blocks this tool's registration, not manual mail sent outside the tool.

## Primary references

[Google compose UI](https://developers.google.com/workspace/add-ons/gmail/extending-compose-ui), [compose event fields](https://developers.google.com/workspace/add-ons/concepts/event-objects), [unpublished add-on testing](https://developers.google.com/workspace/add-ons/how-tos/testing-workspace-addons), [Apps Script identity tokens](https://developers.google.com/apps-script/reference/script/script-app#getIdentityToken()), [Workspace installation controls](https://knowledge.workspace.google.com/admin/apps/get-started-as-a-marketplace-app-admin), [SMTP2GO tracking limitations](https://support.smtp2go.com/hc/en-gb/articles/360003124714-Open-Tracking), [SMTP2GO webhooks](https://developers.smtp2go.com/docs/webhooks-overview), [webhook authorization settings](https://developers.smtp2go.com/docs/setup-a-webhook), [Workers static assets](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/).
