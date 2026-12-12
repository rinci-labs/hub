# Tenants

A tenant is an organization on the hub. Every API key, provider, sender
domain, workflow, run, usage record, email event and log line belongs to one
tenant, and every query reads only the current tenant's rows. Use this page to
create tenants, manage members and invitations, verify sender domains, add the
tenant's own email providers and change tenant settings.

All routes are under `/api/tenants` and need the `user` scope. "Current"
means the tenant the request acts on: the API key's tenant, or the one named
by `x-tenant-id` (see [Authentication](authentication.md#which-tenant-a-request-acts-on)).

## Concepts

| Thing | What it is |
| --- | --- |
| Tenant | An organization, addressed by `id` (UUID) or `slug`. Stored as a Better Auth organization on the same tables. |
| Member | A user in a tenant, with role `owner`, `admin` or `member`. A user can be in many tenants. A tenant always keeps at least one owner. |
| Invitation | An email with an accept link. Accepting makes the person a member with the invited role. |
| Sender domain | A domain the tenant proved it owns with a DNS TXT record. Subdomains of a verified domain are covered too. Only one tenant can hold a domain verified; an unverified claim does not block anyone. |
| Tenant email provider | The tenant's own SMTP, Zoho SMTP, Resend, Amazon SES or Azure Communication Services account. Its secret is encrypted at rest (AES-256-GCM, `TENANT_SECRET_KEY`) and never returned. |
| Settings | Policy flags and limits for the tenant. Some are platform-admin only. |

### The default tenant

The hub has one built-in tenant, slug `default`, id
`00000000-0000-4000-8000-000000000001`. It holds data from before
multi-tenancy. When its settings leave a flag unset, it keeps the old
behaviour: it may use the platform email providers and platform AI keys, send
from any address, use ad-hoc SMTP, and reach private network addresses
(webhooks, workflow `http` steps, provider URLs). Every other tenant may only
reach public addresses.

## Tenant object

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string (UUID) | Tenant id. |
| `slug` | string | 1 to 48 lowercase letters, digits or dashes; starts and ends with a letter or digit. Unique. |
| `name` | string | Display name, 1 to 120 characters. |
| `status` | `active` or `suspended` | A suspended tenant gets `403` on every request that selects it, its queued emails fail, and the worker refuses its queued workflow jobs (the run is not executed). |
| `settings` | object | The stored settings (see below). Unset fields use the defaults in the table below. |
| `role` | `owner`, `admin`, `member` or `null` | The caller's role. `null` in `GET /api/tenants?all=true`. |
| `createdAt`, `updatedAt` | string (ISO 8601) | |

## Settings

| Field | Type | Default | Who may set | Meaning |
| --- | --- | --- | --- | --- |
| `requestsPerMinute` | integer 1 to 100000 | `TENANT_DEFAULT_REQUESTS_PER_MINUTE` (600) | Platform admin | Authenticated API requests per minute for the whole tenant. |
| `emailsPerMinute` | integer 1 to 100000 | `TENANT_DEFAULT_EMAILS_PER_MINUTE` (120) | Platform admin | Emails accepted per minute (API sends and workflow email steps). |
| `allowPlatformProviders` | boolean | New tenants: `false`. Default tenant: `true` | Platform admin | When the tenant has no usable email provider of its own, deliver through the platform providers. |
| `enforceVerifiedDomains` | boolean | New tenants: `true`. Default tenant: `false` | Tenant admin | The From address must be on one of the tenant's verified domains. |
| `allowAdhocSmtp` | boolean | New tenants: `false`. Default tenant: `true` | Platform admin | Allow the `smtp` field (per-request SMTP credentials) on `POST /api/emails/send`. |
| `allowPlatformAi` | boolean | New tenants: `false`. Default tenant: `true` | Platform admin | Use the platform AI keys (after the tenant's own providers). |
| `aiRequestsPerMinute` | integer 1 to 100000 | `TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE` (60) | Platform admin | AI requests per minute (gateway calls and workflow `llm` steps). |
| `serviceRequestsPerMinute` | integer 1 to 100000 | `TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE` (120) | Platform admin | Calls through the [service gateway](services.md) per minute. |
| `aiTokensPerDay` | integer 0 to 10000000000 | `TENANT_DEFAULT_AI_TOKENS_PER_DAY` (1000000) | Platform admin | Input plus output tokens per 24-hour window. `0` means no cap. |

New tenants are created with the four flags stored explicitly
(`allowPlatformProviders: false`, `enforceVerifiedDomains: true`,
`allowAdhocSmtp: false`, `allowPlatformAi: false`). Unknown setting names are
rejected with `400`. How the limits are counted is in
[Usage and limits](usage-and-limits.md).

## Tenants

### List tenants

`GET /api/tenants` lists the tenants the caller belongs to, oldest
membership first. Platform admins may add `?all=true` to list every tenant
(at most 500, oldest first, `role: null`).

```bash
curl "$HUB_URL/api/tenants" -H "Authorization: Bearer $HUB_API_KEY"
```

```json
{
  "tenants": [
    {
      "id": "3f6c2a1e-8d4b-4c7a-9e21-5b0f1d2c3a4e",
      "slug": "acme",
      "name": "Acme",
      "status": "active",
      "settings": { "allowPlatformProviders": false, "enforceVerifiedDomains": true, "allowAdhocSmtp": false, "allowPlatformAi": false },
      "role": "owner",
      "createdAt": "2026-12-01T08:00:00.000Z",
      "updatedAt": "2026-12-01T08:00:00.000Z"
    }
  ]
}
```

### Create a tenant

`POST /api/tenants`. The caller becomes `owner`. API keys cannot create
tenants (`403`); use a signed-in session or the service key.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `name` | string, 1 to 120 chars | yes | | Display name. |
| `slug` | string | no | Derived from `name` (lowercased, accents removed, other characters turned into dashes, cut to 48) | Must match the slug rule above. |
| `settings` | object | no | The new-tenant flags | Only platform admins may include platform-only fields; tenant users may set `enforceVerifiedDomains`. |

```bash
curl -X POST "$HUB_URL/api/tenants" \
  -b cookies.txt -H "Content-Type: application/json" \
  -d '{"name": "Acme", "slug": "acme"}'
```

The response is the tenant object with `role: "owner"`.

### Read and update the current tenant

`GET /api/tenants/current` returns the current tenant (any member).

`PATCH /api/tenants/current` needs the tenant `admin` role. Only the fields
you send change; `settings` are merged into the stored settings.

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `name` | string, 1 to 120 chars | no | New name. |
| `status` | `active` or `suspended` | no | Platform admins only. |
| `settings` | object | no | See [Settings](#settings) for who may set what. |

Other fields are rejected with `400`.

```bash
curl -X PATCH "$HUB_URL/api/tenants/current" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"name": "Acme Inc.", "settings": {"enforceVerifiedDomains": true}}'
```

## Members

All member routes need the tenant `admin` role (or a platform admin).

| Member field | Type | Meaning |
| --- | --- | --- |
| `userId` | string (UUID) | |
| `email` | string | |
| `name` | string or `null` | |
| `status` | `active` or `disabled` | Account status. |
| `role` | `owner`, `admin` or `member` | Role in this tenant. |
| `apiKeyCount` | number | The member's API keys in this tenant. |
| `joinedAt` | string | |
| `lastSeenAt` | string or `null` | |

### List members

`GET /api/tenants/current/members` returns `{"members": [...]}` (at most 500).

### Add a member

`POST /api/tenants/current/members` adds a user by email. If no user has that
email yet, one is created (without a password; they sign in with Google or
GitHub using that email, or set a password with "Forgot password"). If the
user is already a member, their role is set to the given role.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `email` | string (email) | yes | | The user's email. |
| `name` | string, 1 to 120 chars | no | | Display name. When given, it also replaces the name of an existing user. |
| `role` | `owner`, `admin` or `member` | no | `member` | Only owners and platform admins may grant `owner`. |

```bash
curl -X POST "$HUB_URL/api/tenants/current/members" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"email": "grace@acme.com", "role": "admin"}'
```

```json
{
  "userId": "e4d3c2b1-a098-4f7e-8d6c-5b4a39281706",
  "email": "grace@acme.com",
  "name": null,
  "status": "active",
  "role": "admin",
  "apiKeyCount": 0,
  "joinedAt": "2026-12-11T11:00:00.000Z",
  "lastSeenAt": "2026-12-11T11:00:00.000Z"
}
```

### Change a role

`PATCH /api/tenants/current/members/:userId` with `{"role": "member"}`.
Granting `owner`, or changing the role of an owner, needs an owner or platform
admin. The last owner cannot be changed (`400 A tenant needs at least one owner`).
The response is `{"userId": "...", "role": "member"}`.

### Remove a member

`DELETE /api/tenants/current/members/:userId` removes the membership and
revokes that user's API keys for this tenant. Removing an owner needs an
owner or platform admin, and the last owner cannot be removed. Response:
`{"deleted": true}`.

## Invitations

Invitations are sent by email with a link to
`{DASHBOARD_URL}/#/invite/<invitationId>`. They expire after 7 days. Sending
and cancelling need a **signed-in dashboard session** of a tenant admin; API
keys and the service key get
`403 Invitations are sent from a signed-in dashboard session`.

| Invitation field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Invitation id. |
| `email` | string | Invited address. |
| `role` | `owner`, `admin` or `member` | Role on accepting. |
| `status` | string | Better Auth status, for example `pending`. |
| `expiresAt`, `createdAt` | string | |

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/api/tenants/current/invitations` | Tenant admin | Pending invitations, oldest first. |
| POST | `/api/tenants/current/invitations` | Tenant admin session | Body `{"email": "...", "role": "member"}` (`role` defaults to `member`; `owner` needs an owner). Sends the email. |
| DELETE | `/api/tenants/current/invitations/:id` | Tenant admin session | Cancel. Response `{"deleted": true}`. |

The invited person signs in (or signs up with the invited email) and accepts
with `POST /api/identity/organization/accept-invitation`
(`{"invitationId": "..."}`) or rejects with `.../reject-invitation`. The
dashboard does this from the invite link.

Errors that Better Auth reports while inviting are passed on: its `403` as
`403`, `404` as `404 Invitation not found`, `409` as `409`, anything else as
`400`, each with Better Auth's message.

## Sender domains

A tenant proves it owns a domain by publishing a TXT record. With
`enforceVerifiedDomains` on, the From address of every email must be on a
verified domain or one of its subdomains. A verified domain also lets people
with a verified email on that domain join the tenant automatically as
`member` when they belong to no tenant.

| Domain field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Domain id. |
| `domain` | string | Lowercased, without a trailing dot. |
| `status` | `pending` or `verified` | |
| `verifiedAt` | string or `null` | |
| `createdAt` | string | |
| `verification.type` | `TXT` | |
| `verification.name` | string | `_rinci-hub.<domain>` |
| `verification.value` | string | `rinci-hub-verify=<token>` (32 hex characters) |

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/api/tenants/current/domains` | Any member | `{"domains": [...]}` |
| POST | `/api/tenants/current/domains` | Tenant admin | Body `{"domain": "acme.com"}` (3 to 253 chars). Returns the domain with its TXT record. |
| POST | `/api/tenants/current/domains/:id/verify` | Tenant admin | Looks up the TXT record. A domain that is already verified is returned as is. |
| DELETE | `/api/tenants/current/domains/:id` | Tenant admin | Response `{"deleted": true}`. |

```bash
curl -X POST "$HUB_URL/api/tenants/current/domains" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"domain": "acme.com"}'
```

```json
{
  "id": "b7a6c5d4-e3f2-4a1b-9c8d-7e6f5a4b3c2d",
  "domain": "acme.com",
  "status": "pending",
  "verifiedAt": null,
  "createdAt": "2026-12-11T11:05:00.000Z",
  "verification": {
    "type": "TXT",
    "name": "_rinci-hub.acme.com",
    "value": "rinci-hub-verify=4f9c2e7a1b8d3c6e5f0a9b2c7d4e1f8a"
  }
}
```

Publish `_rinci-hub.acme.com TXT "rinci-hub-verify=4f9c..."`, wait for DNS,
then call verify. If the record is not found:
`400 TXT record _rinci-hub.acme.com with value "rinci-hub-verify=..." was not found. DNS changes can take a few minutes.`

## Tenant email providers

A tenant's own providers deliver its email, lowest `priority` first. If it has
none that can be used and `allowPlatformProviders` is on, the platform
providers are used. See [Email](email.md#delivery).

All routes need the tenant `admin` role. The test route also accepts API keys with `emails:send` (see [Test a provider](#test-a-provider)). Creating or changing a secret needs
`TENANT_SECRET_KEY` on the hub (otherwise `503`).

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `name` | string, 1 to 64 chars | yes (create) | | Unique within the tenant. |
| `type` | `smtp`, `zoho`, `resend`, `ses` or `acs` | yes (create) | | `zoho` is SMTP. `ses` and `acs` send through the provider's HTTPS API. Cannot be changed later. |
| `priority` | integer 0 to 1000 | no | `0` | Lower is tried first. |
| `enabled` | boolean | no | `true` | Disabled providers are skipped. |
| `config.host` | string, up to 253 chars | SMTP and Zoho | | SMTP server. Must resolve to a public address (except on the default tenant). |
| `config.port` | integer 1 to 65535 | SMTP and Zoho | | SMTP port. |
| `config.user` | string, up to 320 chars | SMTP and Zoho | | SMTP login. Also the From fallback. |
| `config.tls` | `auto`, `starttls` or `implicit` | no (SMTP and Zoho only) | `auto` | How the SMTP connection uses TLS. See [TLS modes](#smtp-tls-modes). |
| `config.endpoint` | URL | Resend: no. ACS: yes. | Resend: `RESEND_ENDPOINT` (`https://api.resend.com/emails`) | Resend API endpoint, or the ACS resource endpoint. Must be public (except on the default tenant). For ACS it must be `https://<name>.communication.azure.com`. |
| `config.region` | AWS region, such as `us-east-1` | SES | | Region of the SES identity. The API host is `email.<region>.amazonaws.com`; it cannot be set otherwise. |
| `config.accessKeyId` | string, up to 128 chars | SES | | IAM access key id. Not secret; returned in responses. |
| `config.configurationSet` | string, up to 64 chars | no (SES only) | | SES configuration set applied to every email. |
| `config.defaultFrom` | email address, up to 320 chars | SES, ACS and Resend: yes. SMTP and Zoho: only when `config.user` is not an email address (for example SendGrid's `apikey`) | `config.user` | From address when a request gives none, and for test sends. Use an address on a verified sender domain. A provider saved without one where it is required is refused with `400`. |
| `secret` | string, 1 to 4096 chars | yes (create) | | SMTP password, Resend API key, SES secret access key, or ACS access key. Never returned. |

Other `config` fields are rejected, and so are fields that belong to another
type (for example `config.host` on an `ses` provider).

| Response field | Meaning |
| --- | --- |
| `id`, `name`, `type`, `priority`, `enabled`, `config`, `createdAt`, `updatedAt` | As stored. |
| `hasSecret` | `true` when a secret is stored. |

| Method | Path | What |
| --- | --- | --- |
| GET | `/api/tenants/current/email-providers` | `{"providers": [...]}` |
| POST | `/api/tenants/current/email-providers` | Create. |
| PATCH | `/api/tenants/current/email-providers/:id` | Change `name`, `priority`, `enabled`, `config` (merged into the stored config) or `secret`. Other fields are rejected. |
| DELETE | `/api/tenants/current/email-providers/:id` | Response `{"deleted": true}`. |
| POST | `/api/tenants/current/email-providers/:id/test` | Send one test email through this provider only. See [Test a provider](#test-a-provider). |

```bash
curl -X POST "$HUB_URL/api/tenants/current/email-providers" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "acme-smtp",
    "type": "smtp",
    "priority": 0,
    "config": {"host": "smtp.acme.com", "port": 587, "user": "mailer@acme.com", "defaultFrom": "noreply@acme.com"},
    "secret": "smtp-password"
  }'
```

```json
{
  "id": "0f1e2d3c-4b5a-4968-8776-655443322110",
  "name": "acme-smtp",
  "type": "smtp",
  "priority": 0,
  "enabled": true,
  "config": { "host": "smtp.acme.com", "port": 587, "user": "mailer@acme.com", "defaultFrom": "noreply@acme.com" },
  "hasSecret": true,
  "createdAt": "2026-12-11T11:10:00.000Z",
  "updatedAt": "2026-12-11T11:10:00.000Z"
}
```

An SES provider:

```bash
curl -X POST "$HUB_URL/api/tenants/current/email-providers" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "acme-ses",
    "type": "ses",
    "config": {"region": "eu-west-1", "accessKeyId": "AKIA...", "defaultFrom": "noreply@acme.com"},
    "secret": "<secret access key>"
  }'
```

An ACS provider. The dashboard also accepts the resource connection string
(`endpoint=...;accesskey=...`) and splits it into `config.endpoint` and
`secret` before saving. The API takes the two parts only.

```bash
curl -X POST "$HUB_URL/api/tenants/current/email-providers" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "acme-acs",
    "type": "acs",
    "config": {"endpoint": "https://acme.communication.azure.com", "defaultFrom": "DoNotReply@acme.com"},
    "secret": "<access key>"
  }'
```

What each provider type needs on the provider's side is in
[Email](email.md#amazon-ses-and-azure-communication-services).

### Test a provider

`POST /api/tenants/current/email-providers/:id/test` sends one email right
away through this provider only. It is not queued and no other provider is
tried. It works when the provider is disabled.

Access: a signed-in tenant owner or admin, a platform admin, or an API key
with the `emails:send` scope whose owner is a tenant admin. Members get `403`.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `to` | email address | yes | | Recipient. |
| `subject` | string, 1 to 200 chars | no | `Test email through <name>` | Subject. |
| `text` | string, up to 20000 chars | no | a short sentence naming the provider | Plain-text body. |
| `html` | string, up to 200000 chars | no | | HTML body. |

Other fields are rejected (`400`). The From address is the provider's
`config.defaultFrom`, else `config.user`, with your name as display name.
When the tenant enforces verified domains, its domain must be verified. The
provider's host or endpoint goes through the same outbound check as a real
send.

A refusal by the provider is not an HTTP error: the answer is `200` with
`ok: false`. A sender that is not allowed, a blocked host and a secret that
cannot be decrypted are reported the same way. The error text never contains
the stored secret.

Example request and answers (the ids and messages are made up):

```bash
curl -X POST "$HUB_URL/api/tenants/current/email-providers/0f1e2d3c-4b5a-4968-8776-655443322110/test" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"to": "you@acme.com"}'
```

```json
{
  "ok": true,
  "messageId": "<0100018c-example@email.amazonses.com>",
  "provider": { "id": "0f1e2d3c-4b5a-4968-8776-655443322110", "name": "acme-smtp", "type": "smtp" },
  "durationMs": 812
}
```

```json
{
  "ok": false,
  "error": "SES send failed (403): InvalidClientTokenId: The security token included in the request is invalid.",
  "retryable": false,
  "provider": { "id": "0f1e2d3c-4b5a-4968-8776-655443322110", "name": "acme-ses", "type": "ses" },
  "durationMs": 140
}
```

`retryable` is `true` when the same test may work later (a network error, an
SMTP error, or an HTTP 429 or 5xx from an API provider).

Each test records an email event (`sent` or `failed`, the provider type and
id, `metadata.test: true`) and, when sent, one `email` usage record. Tests are
limited to 10 per minute per tenant (`429`), separate from the tenant email
budget.

| Status | Why |
| --- | --- |
| 400 | Bad body. |
| 403 | Not a tenant admin, or an API key without `emails:send`. |
| 404 | No provider with this id in the current tenant. |
| 429 | More than 10 tests in a minute. |
| 503 | `TENANT_SECRET_KEY` is not set. |

### SMTP TLS modes

`config.tls` applies to `smtp` and `zoho` providers. Platform SMTP from the
environment is not affected.

| Mode | Behaviour |
| --- | --- |
| `auto` (default, also for providers saved before this field existed) | Port 465 or 2465: implicit TLS. Port 587 or 2587: STARTTLS is required. Any other port: STARTTLS is used when the server offers it, plain otherwise. |
| `starttls` | Connects in plain text and requires STARTTLS on any port. |
| `implicit` | TLS from the first byte on any port. |

The tenant's AI providers and service accounts are managed under
`/api/ai/providers` ([AI gateway](ai-gateway.md#tenant-ai-providers)) and
`/api/services/accounts` ([Services](services.md)).

## Errors

| Status | `message` (example) | Why |
| --- | --- | --- |
| 400 | `Slug must be 1-48 lowercase letters, digits or dashes` | Bad slug (validation). |
| 400 | `Tenant name must contain letters or digits` | No slug could be derived from the name. |
| 400 | `"acme" is not a valid domain` | Domain fails the hostname rule. |
| 400 | `TXT record ... was not found. ...` | Verify before the DNS record is visible. |
| 400 | `A tenant needs at least one owner` | Changing or removing the last owner. |
| 400 | `SMTP providers need config.host, config.port and config.user` | |
| 400 | `SES providers need config.region, for example us-east-1` | Missing or malformed region. |
| 400 | `ACS providers need config.endpoint as https://<name>.communication.azure.com` | Missing endpoint, or a host outside `communication.azure.com`. |
| 400 | `SES providers do not use config.host` | A field of another provider type. |
| 400 | `Destination host "10.0.0.5" resolves to a private address` | A non-default tenant used a private host or endpoint. |
| 403 | `API keys are bound to one tenant and cannot create tenants` | |
| 403 | `A user may own at most 5 tenants` | `TENANT_MAX_OWNED_PER_USER`. |
| 403 | `Only platform admins may set: requestsPerMinute` | A platform-only setting from a tenant user. |
| 403 | `Platform admin access required` | `status` change or `?all=true` by a non-platform-admin. |
| 403 | `Tenant admin role required` | Admin route called by a `member`. |
| 403 | `Only owners can grant the owner role` | |
| 403 | `Invitations are sent from a signed-in dashboard session` | Invite or cancel with an API key or the service key. |
| 404 | `Member not found`, `Domain not found`, `Email provider not found`, `Invitation not found` | Unknown id, or an id of another tenant. |
| 409 | `Tenant slug "acme" is taken` | |
| 409 | `Domain "acme.com" is already verified by another tenant` | On add or verify. |
| 409 | `Domain "acme.com" is already added to this tenant` | |
| 409 | `A provider named "acme-smtp" already exists` | |
| 503 | `Tenant provider storage (TENANT_SECRET_KEY is not configured) is unavailable` | The hub has no `TENANT_SECRET_KEY`. |

Every error has the standard body described in the
[API reference](api-reference.md#errors).

## Limits

- Member lists return at most 500 members; `?all=true` returns at most 500 tenants.
- Non-admin users may own at most `TENANT_MAX_OWNED_PER_USER` tenants (default 5).
- Invitations expire after 7 days.
- Rate limits per tenant: see [Usage and limits](usage-and-limits.md).

## Related

- [Authentication](authentication.md)
- [Email](email.md)
- [AI gateway](ai-gateway.md)
- [Services](services.md)
- [Usage and limits](usage-and-limits.md)
- [API reference](api-reference.md)
