# Security and deliverability audit

Checked October 26, 2026, against the production owner pilot, its installed Apps Script source, the locked dependencies, public DNS, and the previously authorized received test message. This is a bounded engineering audit, not a penetration-test certification or an inbox-placement guarantee. Mail continues to send directly through Google Workspace; no other email provider or relay was configured.

## Received-message and DNS evidence

The controlled received message has the Gmail `INBOX` label. Its receiving `Authentication-Results` reports SPF pass and DMARC pass. DKIM also passes, but the signing domain is Google's fallback `frc11096-org.20251104.gappssmtp.com`, rather than a domain aligned with the visible From domain `frc11096.org`. DMARC therefore passes through aligned SPF in this message. Passing authentication on one message does not establish delivery to other providers or future inbox placement.

Public DNS has one SPF policy, `v=spf1 include:_spf.google.com ~all`, Google Workspace MX records, and DMARC `v=DMARC1; p=reject`. The default `google._domainkey` name returns NXDOMAIN; this lookup alone would not prove that no custom selector exists. The received signature is the direct evidence that this test lacked aligned DKIM. No DNS, routing, SPF, DMARC enforcement, or Workspace policy was changed.

The received MIME message includes both UTF-8 plain-text and HTML alternatives. The HTML contains ordinary descriptive link text, one first-party tracking redirect, an optional preference link, and the selected 1 × 1 pixel. Google accepted the DKIM signature after this content was inserted. No message bodies or full raw headers were checked into this repository.

The earlier image-blocking result is not proof of spam classification: Gmail can block external images because of recipient settings or a suspicious-message assessment. The available evidence does not distinguish those causes. The message's inbox label and authentication results are the concrete observations.

## Corrected application defects

Two new regression tests first failed against the previous implementation. A stale compose action could reissue insertion markup after a record was sent, and a single patch could archive a record while setting its tracking flag back to enabled. Registration retries and new link insertion now require an enabled, prepared record. Suppression is checked before link creation. Validation considers the resulting archive state before applying any mutation, so an invalid combined patch makes no partial changes.

New redirect targets require exact matches against `TRACKED_LINK_HOSTS`. Production currently permits `frc11096.org`, `www.frc11096.org`, and `sponsor.frc11096.org`. Lookalike suffixes, unapproved subdomains, arbitrary external destinations, credentials, custom ports, non-HTTPS schemes, and nested tracking URLs are rejected. Labels that are URLs must match their actual target; descriptive prose labels remain supported. The destination remains immutable and stored server-side, so a visitor cannot change a redirect using query parameters. Existing links keep working after archiving, suppression, or retention cleanup. An approved host is not a guarantee that every future page on it remains safe; site changes and additional redirects still need review.

Both Google and Access identities now require an explicit `ALLOWED_SENDERS` match in addition to the existing verified signatures, issuers, audiences, and domain checks. Production is restricted to the owner. Expiry and issued-at claims are mandatory; Google identity also requires a subject. A valid token from an unapproved account in the same domain is rejected. Adding a teammate requires updating both this allowlist and the Access policy deliberately.

The installed add-on defaults to link tracking with its email-preferences footer selected. Open tracking is an explicit checkbox. This reduces the default markup and makes a links-only workflow available; it does not establish a measurable spam-score improvement. The individual pixel-only action remains available. No additional Gmail scope was requested. The add-on still cannot read the draft body or intercept Gmail Send, so repeated insertion, recipient changes after insertion, and forgotten manual activation remain operational limitations.

## Public tracking endpoints

The audit reproduced Cloudflare error 1010 for a generic HTTP client on public pixel and link URLs. Google image-proxy, browser, and tested Proofpoint-style user agents reached those endpoints. Browser Integrity Check caused the generic-client block before the Worker ran.

With explicit owner approval, configuration rule `a3854dd5b5e9448fa4b11e6ed9fee741` was enabled. It changes only Browser Integrity Check for GET/HEAD requests matching:

```text
(http.host eq "outreach.frc11096.org" and http.request.method in {"GET" "HEAD"} and (starts_with(http.request.uri.path, "/i/") or starts_with(http.request.uri.path, "/l/") or starts_with(http.request.uri.path, "/u/")))
```

The previously blocked generic client then received a GIF 200, link 302, and preferences-page 200 without a challenge or login. `/api/*`, `/team/*`, preference POSTs, the apex/www website, and other Cloudflare protections are outside this exception. An unauthenticated ordinary-browser API request still requires authentication. Other mail-security products or destination websites may impose their own checks.

## Validation and remaining work

All 25 automated tests pass, including token verification, sender restriction, stale compose rejection, conflicting archive settings, redirect safety, URL-label matching, opt-out origin checks, suppression, scanner/proxy classification, retention behavior, and links-only versus explicitly selected pixel insertion. TypeScript checking and Wrangler's deployment dry run pass. `npm audit` reports no known advisories for the locked dependency tree as of this audit; this is not a claim that the software has no vulnerabilities. Installed Worker types match the currently published package. The corrected Worker is deployed, and the installed Apps Script source was updated without changing its manifest permissions. In the live Gmail draft test, default insertion produced exactly two links and zero images; deliberately using the pixel-only action then produced exactly one tracking image. Its load was labeled as a draft preview and excluded from totals. The audit-created record was archived with tracking disabled and the unsent draft was discarded. No additional email was sent during this audit.

A Workspace administrator must generate the actual DKIM public key for this domain, publish Google's exact selector/TXT value in DNS, and start authentication in Google Admin. Use a 2048-bit key if the domain's DNS provider supports it. Do not invent a key, substitute Google's fallback selector, remove the existing SPF policy, or weaken `p=reject` to conceal a failure. Send another controlled message afterward and confirm a passing signature whose `d=` domain aligns with `frc11096.org`.

There is no DMARC aggregate-report destination in the current record. A dedicated, authorized reporting mailbox or service would be needed before adding `rua`; no new reporting destination was silently configured. Reputation, complaints, recipient relevance, message content, send volume, and each receiver's filtering still affect delivery. This native add-on cannot inject RFC 8058 one-click unsubscribe headers or provide bulk-sender compliance automatically. The body preference link is a confirmation flow, not a one-click header implementation. Native Gmail also provides no automatic bounce processing or complaint feed to this app; honor those manually in the shared do-not-contact list.

For messages where deliverability matters more than measurement, direct team links and no pixel remove the tracking elements entirely; no tracked mode is guaranteed to be equivalent. Do not send repetitive blasts, re-contact opt-outs, or infer that a proxy load proves a sponsor read the message. External mailbox-provider testing and ongoing domain-reputation monitoring were not performed in this audit.

## Primary sources

[Google sender guidelines](https://support.google.com/mail/answer/81126), [Google DKIM setup](https://knowledge.workspace.google.com/admin/security/set-up-dkim), [Google DMARC setup](https://knowledge.workspace.google.com/admin/security/set-up-dmarc), [Gmail image handling](https://support.google.com/mail/answer/145919), [Gmail compose-action limits](https://developers.google.com/workspace/add-ons/gmail/extending-compose-ui), [Cloudflare error 1010](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/), [configuration rules](https://developers.cloudflare.com/rules/configuration-rules/create-api/), and [Workers best practices](https://developers.cloudflare.com/workers/best-practices/workers-best-practices/).
