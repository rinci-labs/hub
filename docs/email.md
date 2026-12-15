# Email

The hub accepts an email, checks the tenant's sending policy, puts the email
on a queue and returns at once. A background worker delivers it through the
tenant's own providers (SMTP, Zoho SMTP, Resend, Amazon SES or Azure
Communication Services) or, when allowed, through
the platform providers, trying the next provider when one fails.

Use it when your application needs to send transactional email without
holding SMTP or Resend credentials itself.

## Two ways to send

| Endpoint | Body | Use it for |
| --- | --- | --- |
| `POST /api/emails/send` | `to`, `subject`, `body` (text or HTML in one field) | The hub's own format. One recipient. Supports idempotency, SMTP account choice and ad-hoc SMTP. |
| `POST /api/emails` | Resend-style: `from`, `to`, `subject`, `text`, `html` | Code written for Resend's `POST /emails`. Up to 50 recipients. Returns an id. |

Both need the `emails:send` scope and a tenant. Both answer once the email is
queued, not when it is delivered.

Both also take `template: { id, variables }` instead of the subject and body,
to send a stored [email template](email-templates.md). The template is
rendered when the request arrives, so later edits to it do not change emails
already queued.

## POST /api/emails/send

```bash
curl -X POST "$HUB_URL/api/emails/send" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "x-idempotency-key: invoice-2026-0042" \
  -d '{
    "to": "ada@example.org",
    "from": {"name": "Acme Billing", "email": "billing@acme.com"},
    "subject": "Your invoice 2026-0042",
    "body": "<p>Hi Ada,</p><p>Your invoice is attached to your account.</p>"
  }'
```

```json
{ "queued": true }
```

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `to` | string (one email address) | yes | | The recipient. |
| `subject` | string | yes, unless `template` | | Subject line. |
| `body` | string | yes, unless `template` | | Text or HTML. See [HTML and text](#html-and-text). |
| `template` | `{id, variables?}` | no | | A stored [email template](email-templates.md) (id or slug) and its values, instead of `subject` and `body`. |
| `from` | string or `{name, email}` | no | The provider's sender | See [Sender address](#sender-address). |
| `by` | same as `from` | no | | Used only when `from` is missing. |
| `account` | string | no | The first platform SMTP account | A platform SMTP account id, for example `hello` or `ryu` (from `SMTP_DEFAULT_PASS` and `SMTP_RYU_PASS`). Only used when delivery goes through the platform SMTP provider. An unknown id fails delivery. |
| `smtp` | object | no | | Ad-hoc SMTP credentials for this one email: `host` (string), `port` (number), `user` (string), `pass` (string). All four are required when `smtp` is given. Needs the `allowAdhocSmtp` tenant setting. Delivery then uses only these credentials, with no fallback. |

| Header | Meaning |
| --- | --- |
| `x-idempotency-key` | Optional. See [Idempotency](#idempotency). The header `idempotency-key` (without `x-`) is not read by this route. |

## POST /api/emails (Resend-compatible)

```bash
curl -X POST "$HUB_URL/api/emails" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "from": "Acme <hello@acme.com>",
    "to": ["ada@example.org", "Grace Hopper <grace@example.org>"],
    "subject": "Release notes",
    "html": "<html><body><h1>Version 2</h1><p>What changed.</p></body></html>",
    "text": "Version 2: what changed.",
    "tags": [{"name": "category", "value": "release"}]
  }'
```

```json
{ "id": "email_5f3c9a2b7e1d4c6f8a0b2d4e6f8a1c3e", "queued": true }
```

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `from` | string or `{name, email}` | no | The provider's sender | See [Sender address](#sender-address). |
| `by` | same as `from` | no | | Used only when `from` is missing. |
| `to` | string or array of 1 to 50 strings | yes | | Each entry is `user@example.com` or `Name <user@example.com>`. |
| `subject` | string, 1 to 998 chars | yes, unless `template` | | Subject line. |
| `text` | string, up to 500000 chars | one of `text`/`html`, unless `template` | | Plain-text body. Used only when `html` is absent. |
| `html` | string, up to 500000 chars | one of `text`/`html`, unless `template` | | HTML body. When present it is the body, and the plain-text part is derived from it (`text` is then not sent). |
| `reply_to` | string or array | no | | Accepted and validated, but not used: the email is sent without a Reply-To. |
| `tags` | array of up to 10 `{name, value}` | no | | Stored with the email event (`metadata.tags`). Not sent to the provider. `name` 1 to 64 chars, `value` 1 to 256 chars. |
| `template` | `{id, variables?}` | no | | A stored [email template](email-templates.md) (id or slug) and its values, instead of `subject`, `text` and `html`. The rendered HTML and text are both sent. |

| Response field | Meaning |
| --- | --- |
| `id` | `email_` plus 32 hex characters. It is the queue job id and appears as `jobId` on the email events of this email. |
| `queued` | Always `true`. |

Differences from Resend:

- Other Resend fields (`cc`, `bcc`, `attachments`, `headers`, `scheduled_at` and so on) are not supported and are dropped.
- Several recipients become one email with all of them in `To` (joined with `, `), not one email each. With a Resend provider the joined string is sent as a single `to` entry [unverified: whether Resend accepts a comma-joined string there].
- `idempotency-key` and `x-idempotency-key` headers are read but have no effect on this route, because every request gets a new `id`.
- `GET /emails/:id` does not exist. Use the email events (see [Tracking delivery](#tracking-delivery)).

## Sender address

The `from` value (or `by`) can be:

| You send | Result |
| --- | --- |
| `"billing@acme.com"` | From `"Rinci" <billing@acme.com>`. The display name `Rinci` is fixed in the code. |
| `"Acme Billing <billing@acme.com>"` | Used as is. |
| `{"name": "Acme Billing", "email": "billing@acme.com"}` | From `"Acme Billing" <billing@acme.com>`. |
| `"Acme Billing"` (no address) | Only the display name is used; the address comes from the provider. |
| nothing | The provider's address, with the caller's user name as display name (or `Rinci`). |

Which address the provider uses:

| Delivery route | From address |
| --- | --- |
| Tenant SMTP, Zoho, Resend, SES or ACS provider | The request's address; otherwise the provider's `config.defaultFrom`, else `config.user`. SES, ACS and Resend providers, and SMTP providers whose login is not an email address, must have `config.defaultFrom`; the dashboard and the API require it. ACS receives the bare address only; see [below](#amazon-ses-and-azure-communication-services). |
| Platform SMTP | The request's address; otherwise the SMTP account's default sender. |
| Platform Zoho | Always `ZOHO_SMTP_FROM` (or `ZOHO_SMTP_USER`). The request's address is ignored. |
| Platform Resend | Always `RESEND_DEFAULT_FROM` (default `noreply@send.rin.ci`). The request's address is ignored. |

When the tenant has `enforceVerifiedDomains` on:

- At request time, a `from`/`by` address whose domain is not verified (or a
  subdomain of a verified domain) is refused with `403`.
- At delivery time, the final From address is checked again. If it fails,
  the email fails without retry. This matters when the From comes from a
  provider default.

## HTML and text

On `POST /api/emails/send`, `body` is sent as HTML when it looks like HTML:
it contains `<!doctype html`, `<html`, `<body`, or a closing `</table>`,
`</div>`, `</p>`, `</h1>` to `</h6>` or `</span>`. The plain-text part is
then derived by removing tags, scripts and styles. Otherwise `body` is sent
as plain text.

On `POST /api/emails`, the `html` value goes through the same test. An
`html` value without any of those tags (for example `<b>Hi</b>`) is sent as
plain text, tags included.

## Delivery

1. **Accept.** The API checks the tenant (`403` if none), ad-hoc SMTP
   permission, the sender domain, and the tenant's emails-per-minute budget
   (`429`). Then it queues the email and records a `queued` email event.
2. **Plan.** The worker builds the provider list:
   - the tenant's enabled email providers, lowest `priority` first;
   - if none can be used and `allowPlatformProviders` is on, the platform
     providers in the order set by `PUT /api/emails/providers`;
   - with `smtp` in the request, only those ad-hoc credentials.
3. **Send.** Providers are tried in order. Each try records a `processing`
   event, then `sent` (with the provider's message id) or `failed` (with the
   error). The first success ends the job.
4. **Retry.** If every provider fails, the job is retried up to 3 attempts
   in total, with exponential backoff starting at 1 second. Each attempt
   tries every provider again.
5. **No retry** for: no provider configured, tenant suspended or not found,
   a sender that is not allowed, or a tenant provider without a sender
   address. These fail the email at once. The job is also not retried when
   every provider failed permanently: SES or ACS answered with a 4xx status
   other than 429, or the provider's host is blocked by the outbound check.
   SES and ACS answers with 429 or 5xx, and network errors, are retried.
   SMTP and Resend failures are always retried.

Each successful delivery is metered as usage kind `email` (see
[Usage and limits](usage-and-limits.md)). The worker sends at most
`EMAIL_RATE_LIMIT_PER_SECOND` emails per second (default 5) per worker
process.

Tenant providers must use public hosts and endpoints (except on the default
tenant). This is checked when the provider is saved and again before each
send.

## Idempotency

On `POST /api/emails/send`, `x-idempotency-key` turns the request into a
queue job whose id is a hash of the tenant, the key, `to` and `subject`. If a
job with that id is still kept by the queue, the new request is not queued
again; the answer is still `{"queued": true}` and a `queued` email event is
still recorded.

The queue keeps the last 100 completed jobs and failed jobs for up to 24
hours (at most 500), so the protection only lasts while the earlier job is
kept [unverified: exact BullMQ duplicate-id behaviour for removed jobs was not
tested here].

Resend providers also receive an `Idempotency-Key: hub-email/<jobId>` header,
so a retried job does not send twice through Resend.

## Amazon SES and Azure Communication Services

Tenant providers of type `ses` and `acs` send through the provider's HTTPS
API on port 443. Fields are in
[Tenants](tenants.md#tenant-email-providers). They are not available as
platform providers.

### SMTP or HTTPS API

- SMTP needs outbound access to the SMTP port (587, 465, 2587 or 2465). Some
  hosts allow only port 443 outbound. An HTTPS API provider works there.
- SES SMTP needs separate SMTP credentials, one set per region (see
  [Service presets](#service-presets)). The SES API provider uses the IAM
  access key directly.
- With SMTP you can use any SMTP server. The API types work only with their
  own service.

### Amazon SES

- The hub calls the SES API v2 `SendEmail` action at
  `https://email.<region>.amazonaws.com/v2/email/outbound-emails`, signed
  with AWS Signature Version 4. No AWS SDK is used.
- Create an IAM user or role key with permission `ses:SendEmail` on the
  identities you send from. Put the access key id in `config.accessKeyId`
  and the secret access key in `secret`.
- The From address must belong to a verified SES identity (domain or address)
  in the same region. While the account is in the SES sandbox, recipients
  must be verified too [unverified: SES sandbox rules, from AWS docs, not
  tested here].
- `config.configurationSet` is sent as `ConfigurationSetName`.
- The message id in email events is the SES `MessageId`.

### Azure Communication Services

- The hub calls `POST <endpoint>/emails:send?api-version=2023-03-31`, signed
  with the resource access key (HMAC-SHA256, as described in the ACS guide
  "Sign an HTTP request").
- Find the endpoint and keys under Keys in the Communication Services
  resource. The dashboard accepts the connection string and splits it.
- The resource needs a connected Email Communication Services domain. The
  From address must be one of that domain's MailFrom addresses (for example
  `DoNotReply@<your domain>`). ACS sets the display name from the domain's
  sender settings: the hub sends only the bare address, so a display name in
  `from` is dropped [unverified: how ACS chooses the display name was not
  tested].
- ACS accepts the email for later delivery (`202`). The message id in email
  events is the ACS operation id. A `sent` event means ACS accepted the
  email, not that it was delivered.
- No idempotency header is sent. A retried job can send the email twice
  through ACS if the first attempt reached ACS but the answer was lost
  [unverified: ACS `Operation-Id` header semantics for duplicate sends].
- Only endpoints on `*.communication.azure.com` are accepted. Sovereign
  clouds use other domains and are not supported.

The hub has sent no live email through SES or ACS while this was written. The
request formats follow the provider docs and are covered by tests with a fake
HTTP server only.

## Set up a provider in the dashboard

Open the Email page as a tenant owner or admin and choose Add provider under
Email providers. The form has four groups:

- **Service**: pick your email service. It fills in the type, host, port and
  TLS mode, and names the provider. A one-line hint says where to find the
  credentials. For services with several hosts (Amazon SES SMTP, Mailgun,
  Zoho Mail) a second select picks the region, which sets the host.
- **Account**: the login. For a service with a known server, host, port and
  TLS are shown as one line with a Change button. Every field stays
  editable.
- **Sender**: the default sender. Test sends use it, and so do emails sent
  without a From address. Use an address on a verified sender domain.
- **Delivery**: priority (lower is tried first) and Enabled.

A preset only fills the form. The API stores the same fields as for a
provider typed in by hand. Editing a provider shows the stored values; when
the host matches a service, its name is shown too.

After adding a provider, the list offers to send a test email right away.

### Service presets

The values below are what the dashboard fills in. They were checked on
2026-12-11 against each provider's own documentation (links below), except
where marked. Providers change these values; check their docs if a preset
stops working.

| Service | Type | Host | Port and TLS | Username | Secret |
| --- | --- | --- | --- | --- | --- |
| Amazon SES (API) | `ses` | (from the region) | 443, HTTPS | access key id in `config.accessKeyId` | secret access key |
| Azure Communication Services (API) | `acs` | resource endpoint | 443, HTTPS | none | access key (or paste the connection string) |
| Resend | `resend` | `api.resend.com` | 443, HTTPS | none | Resend API key |
| Amazon SES (SMTP) | `smtp` | `email-smtp.<region>.amazonaws.com` | 587, STARTTLS | SES SMTP username | SES SMTP password |
| SendGrid | `smtp` | `smtp.sendgrid.net` | 587, STARTTLS | `apikey` (the word itself) | SendGrid API key with Mail Send permission |
| Mailgun | `smtp` | `smtp.mailgun.org` (US), `smtp.eu.mailgun.org` (EU) | 587, STARTTLS | SMTP login of the domain [unverified: the docs show only placeholders, not the `postmaster@<domain>` form] | SMTP password |
| Postmark | `smtp` | `smtp.postmarkapp.com` | 587, STARTTLS | Server API token | the same Server API token |
| Brevo | `smtp` | `smtp-relay.brevo.com` [unverified: the host appears only in a Brevo code example] | 587, STARTTLS | SMTP login from the SMTP tab | SMTP key (not an API key) |
| Google Workspace / Gmail | `smtp` | `smtp.gmail.com` | 587, STARTTLS | full Google address | app password |
| Microsoft 365 | `smtp` | `smtp.office365.com` | 587, STARTTLS | full mailbox address | mailbox password |
| Zoho Mail | `smtp` | `smtp.zoho.com`, or `smtppro.zoho.com` for organization accounts | 465, implicit TLS | full Zoho address | password or app-specific password |
| Custom SMTP | `smtp` | empty | 587, TLS by port | empty | SMTP password |

Notes per service:

- **Amazon SES (SMTP)**: SMTP credentials are separate from AWS access keys
  and belong to one region. Some regions have no SMTP endpoint (for example
  Cape Town, Milan, Zurich and Bahrain); the region list leaves them out.
  Source: <https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html>
  and <https://docs.aws.amazon.com/general/latest/gr/ses.html>.
- **SendGrid**: source
  <https://www.twilio.com/docs/sendgrid/for-developers/sending-email/integrating-with-the-smtp-api>.
- **Mailgun**: credentials are per sending domain. Source
  <https://documentation.mailgun.com/docs/mailgun/user-manual/sending-messages/send-smtp>.
- **Postmark**: broadcast streams use `smtp-broadcasts.postmarkapp.com`
  instead. Postmark also offers separate SMTP tokens (access key as username,
  secret key as password). Source
  <https://postmarkapp.com/developer/user-guide/send-email-with-smtp>.
- **Brevo**: source <https://developers.brevo.com/docs/smtp-integration>.
- **Google Workspace / Gmail**: an app password needs 2-Step Verification on
  the account. Source
  <https://knowledge.workspace.google.com/admin/gmail/send-email-from-a-printer-scanner-or-app>.
- **Microsoft 365**: SMTP AUTH must be turned on for the mailbox. It is off by
  default for organizations created after January 2020. Microsoft plans to
  retire basic authentication for SMTP AUTH. Source
  <https://learn.microsoft.com/en-us/exchange/mail-flow-best-practices/how-to-set-up-a-multifunction-device-or-application-to-send-email-using-microsoft-365-or-office-365>.
- **Zoho Mail**: the region select also offers `smtp.zoho.eu`, `smtp.zoho.in`
  and `smtp.zoho.com.au` for accounts in other data centers [unverified: these
  hosts are not in Zoho's documentation pages that were checked]. Source for
  `smtp.zoho.com` and `smtppro.zoho.com`:
  <https://www.zoho.com/mail/help/zoho-smtp.html>.

The hints in the form that name menus in a provider's console (for example
"Settings, API Keys") were not checked [unverified: provider console
layouts].

## Test a provider

There are two ways to send a test email from the Email page:

- **Send a test email** card, with **Send through**. "Automatic (normal
  routing)" queues the email through `POST /api/emails`, like your app does.
  Picking one provider sends right away through only that provider and shows
  its answer under the form.
- **Send test** in a provider's row menu. It opens a small form with the
  recipient set to your own address.

Only tenant owners and admins see Send through and Send test.

A test through one provider:

- goes out at once. It is not queued, and no other provider is tried;
- works when the provider is disabled, so you can check it before turning it
  on;
- uses the provider's default sender (else its SMTP username). When the
  tenant enforces verified domains, that sender must be on one;
- is recorded as an email event with `metadata.test: true`, so it shows on
  Email events and Recent emails.

The result says whether the provider accepted the email, with its message
id and how long it took, or gives the provider's error. Accepted means the
provider took the email; it can still bounce later. The API route is
`POST /api/tenants/current/email-providers/:id/test`, described in
[Tenants](tenants.md#test-a-provider).

## Tracking delivery

There is no per-email status endpoint. Delivery is visible as email events:

```bash
curl "$HUB_URL/api/dashboard/email-events?scope=mine&limit=20" \
  -H "Authorization: Bearer $HUB_API_KEY"
```

Each event has `status` (`queued`, `processing`, `sent`, `failed`),
`provider`, `providerId` (tenant providers), `messageId`, `error`, `jobId`
and `requestId`. `scope=all` (tenant admins) shows the whole tenant. This
route needs the `user` scope. A failed event that stored its body can be sent
again with `POST /api/dashboard/email-events/:id/resend` (needs
`emails:send`; members can only resend their own events).

## Platform providers

Platform providers are configured in the hub's environment (`SMTP_*`,
`ZOHO_SMTP_*`, `RESEND_*`; see [self-hosting](self-hosting.md)). They serve
the default tenant and tenants with `allowPlatformProviders`.

### GET /api/emails/providers

Any authenticated caller. Returns non-secret details of the platform
providers.

```json
{
  "order": ["smtp", "resend"],
  "primary": "smtp",
  "fallback": "resend",
  "providers": [
    { "name": "smtp", "order": 0, "role": "primary", "configured": true, "host": "mail.example.com:587", "accounts": ["hello"] },
    { "name": "resend", "order": 1, "role": "fallback", "configured": true, "endpoint": "https://api.resend.com/emails" },
    { "name": "zoho", "order": -1, "role": "disabled", "configured": false, "host": "smtp.zoho.com:465", "accounts": [] }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `order` | Enabled providers in the order they are tried. |
| `primary`, `fallback` | The first and second enabled providers that are also configured. |
| `providers[].name` | `smtp`, `zoho` or `resend`. |
| `providers[].order` | Position in `order`, or `-1` when disabled. |
| `providers[].role` | `primary` (first in `order`), `fallback` or `disabled`. |
| `providers[].configured` | Whether the needed environment variables are set. |
| `providers[].host` | SMTP and Zoho: `host:port`. |
| `providers[].endpoint` | Resend endpoint. |
| `providers[].accounts` | SMTP account ids, or the Zoho user. |

### PUT /api/emails/providers

Platform admins only. Changes the platform order and on/off switches. The
setting is stored in Redis (key `hub:email:providers:config`); without Redis
the call answers `503`. The starting order comes from `EMAIL_PROVIDER_ORDER`
(default `smtp,zoho,resend`), with every provider enabled.

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `order` | non-empty array of `smtp`, `zoho`, `resend` | no | New order. Duplicates are removed. |
| `enabled.smtp`, `enabled.zoho`, `enabled.resend` | boolean | no | Turn a provider on or off. Turning on a provider that is not in `order` appends it (when `order` is not sent). |

```bash
curl -X PUT "$HUB_URL/api/emails/providers" \
  -H "Authorization: Bearer $HUB_SERVICE_KEY" -H "Content-Type: application/json" \
  -d '{"order": ["resend", "smtp"], "enabled": {"zoho": false}}'
```

The response has the same shape as `GET /api/emails/providers`.

Tenants manage their own providers under
`/api/tenants/current/email-providers` ([Tenants](tenants.md#tenant-email-providers)).

## Errors

| Status | `code` | `message` (example) | Why |
| --- | --- | --- | --- |
| 400 | `VALIDATION_ERROR` | (validation details) | Bad body, for example an invalid `to` or neither `text` nor `html`. |
| 404 | `NOT_FOUND` | `Template "welcome" not found` | `template.id` is not a template of this tenant. |
| 422 | `UNPROCESSABLE` | `Missing required template variables: name` | Required template variables are missing; the body lists them in `missing`. |
| 401 | `UNAUTHORIZED` | `Missing or invalid authentication token` | |
| 403 | `FORBIDDEN` | `Missing required scope: emails:send` | |
| 403 | `FORBIDDEN` | `No tenant selected for sending` | |
| 403 | `FORBIDDEN` | `Ad-hoc SMTP credentials are disabled for this tenant` | `smtp` without `allowAdhocSmtp`. |
| 403 | `FORBIDDEN` | `Sender domain "acme.com" is not a verified domain of this tenant` | |
| 403 | `FORBIDDEN` | `Platform admin access required` | `PUT /api/emails/providers`. |
| 429 | `VALIDATION_ERROR` | `Tenant email limit of 120/minute exceeded; retry in 42s` | Tenant email budget. No `retry-after` header; the wait is in the message. |
| 429 | `VALIDATION_ERROR` | `API key limit exceeded` | Request limits, see [Usage and limits](usage-and-limits.md). |
| 500 | `QUEUE_ERROR` | (queue error) | The queue (Redis) could not take the job. A `failed` email event is recorded. |
| 503 | `SERVICE_UNAVAILABLE` | `Redis is unavailable` | `PUT /api/emails/providers` without Redis. |

Delivery failures happen after the response. They appear as `failed` email
events and, when the job fails for good, in the tenant's logs.

## Limits

| Limit | Default | Setting |
| --- | --- | --- |
| Emails accepted per tenant per minute | 120 | `emailsPerMinute`, `TENANT_DEFAULT_EMAILS_PER_MINUTE` |
| Recipients per `POST /api/emails` | 50 | fixed |
| `text` / `html` size | 500000 characters each | fixed |
| Subject (`POST /api/emails`) | 998 characters | fixed |
| Delivery attempts | 3 per email | fixed |
| Worker send rate | 5 per second per worker | `EMAIL_RATE_LIMIT_PER_SECOND` |

The email budget counts accepted emails, including workflow `email` steps,
even if delivery later fails.

## Related

- [Email templates](email-templates.md)
- [Tenants](tenants.md) (sender domains, tenant providers, settings)
- [Workflows](workflows.md) (the `email` step)
- [Usage and limits](usage-and-limits.md)
- [API reference](api-reference.md)
