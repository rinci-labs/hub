# API reference

Every route of the hub, grouped by area, with the credential it needs and a
link to the page that explains it. The generated OpenAPI reference is at
`$HUB_URL/openapi` (spec: `$HUB_URL/openapi/json`); it has the exact
request and response schemas.

## Basics

| Item | Value |
| --- | --- |
| Base URL | `$HUB_URL` (hosted: `https://hub.rin.ci`). Application routes are under `/api`. |
| Format | JSON request and response bodies (`Content-Type: application/json`), except streaming AI (server-sent events) and service gateway calls (passed through). |
| Authentication | `Authorization: Bearer <API key or service key>`, or a dashboard session cookie. See [Authentication](authentication.md). |
| Tenant | `x-tenant-id: <tenant id or slug>` for sessions and the service key. API keys always use their own tenant. |
| Request id | Every response has an `x-request-id` header. Send your own `x-request-id` (1 to 128 characters from `A-Z a-z 0-9 . _ : -`) to reuse it; otherwise the hub makes a UUID. Error bodies repeat it as `requestId`, and logs carry it. |
| Times | ISO 8601 strings in UTC, for example `2026-12-11T09:30:00.000Z`. |
| Ids | UUIDs, except Resend-style email ids (`email_...`). |

### Pagination

There are no cursors or pages. List routes take a `limit` where noted, or
return a fixed maximum:

| Route | Parameter | Range | Default |
| --- | --- | --- | --- |
| `GET /api/workflows/runs`, `GET /api/workflows/:id/runs` | `limit` | 1 to 200 | 50 |
| `GET /api/dashboard`, `/usage`, `/logs`, `/email-events`, `/analytics`, `/users`, `/api-keys` | `limit` | 1 to 200 | 50 |
| `GET /api/usage` | `days` | 1 to 90 | 30 |
| `GET /api/usage/ai` | `days` | 1 to 90 | 7 |
| `GET /api/tenants?all=true` | | at most 500 | |
| `GET /api/tenants/current/members` | | at most 500 | |

Other lists (workflows, providers, accounts, domains, invitations) return
everything the tenant has.

### Response headers

| Header | When |
| --- | --- |
| `x-request-id` | Always. |
| `x-ratelimit-*`, `x-auth-ratelimit-*`, `x-tenant-ratelimit-*` | Rate limit state, see [Usage and limits](usage-and-limits.md#rate-limit-headers). |
| `retry-after` | On `429` from the IP, credential and tenant request limits. |
| `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: no-referrer`, `permissions-policy`, `cache-control: no-store` | Set on handled responses [unverified: whether they are also added to streamed and proxied responses]. |
| `x-hub-service`, `x-hub-service-account`, `x-hub-attempts` | Service gateway calls, see [Services](services.md). |

### CORS

Browsers may call the API with credentials from these origins: the
`AUTH_TRUSTED_ORIGINS` list, `http://localhost:5173` to `:5179` and
`http://127.0.0.1:5173` to `:5179`, `https://in.rin.ci`, `https://hub.rin.ci`,
and `https://*.rinci-hub.pages.dev`. Allowed request headers:
`authorization`, `content-type`, `idempotency-key`, `x-idempotency-key`,
`x-request-id`, `x-tenant-id`. Exposed response headers: `x-request-id`,
`retry-after`.

## Errors

Every error from the hub's own routes has this body:

```json
{
  "error": "FORBIDDEN",
  "code": "FORBIDDEN",
  "message": "Missing required scope: ai:invoke",
  "timestamp": "2026-12-11T15:20:00.000Z",
  "path": "/api/ai/chat",
  "requestId": "8e1f2a3b-4c5d-4e6f-9a0b-1c2d3e4f5a6b"
}
```

| Field | Meaning |
| --- | --- |
| `error` | Same as `code`. |
| `code` | One of the codes below. |
| `message` | What went wrong, for people. Internal errors never include details. |
| `timestamp` | When the error happened. |
| `path` | Request path, without the query string. |
| `requestId` | The request id. Quote it when you report a problem. |

| HTTP | `code` | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | The request is invalid: schema validation, or a rule such as an unverified domain record. |
| 401 | `UNAUTHORIZED` | No valid credential. |
| 403 | `FORBIDDEN` | Missing scope or role, wrong tenant, suspended tenant, or a policy refusal. |
| 404 | `NOT_FOUND` | Unknown resource, or one that belongs to another tenant. Unknown routes give `Route not found`. |
| 409 | `CONFLICT` | A name, slug or domain already in use. |
| 422 | `UNPROCESSABLE` | Required [email template](email-templates.md#required-variables) variables are missing. The body has `missing`, the list of their names. |
| 413 | `VALIDATION_ERROR` | Service gateway request body too large. |
| 429 | `VALIDATION_ERROR` | A rate limit or budget. See [Usage and limits](usage-and-limits.md#the-429-response). |
| 500 | `INTERNAL_ERROR` | Unexpected error. Details are logged with the request id, not returned. |
| 500 | `QUEUE_ERROR` | A job could not be queued (Redis problem). |
| 502 | `SERVICE_UNAVAILABLE` | Service gateway: no account could be reached. |
| 503 | `SERVICE_UNAVAILABLE` | A dependency is missing or down (database, Redis, `TENANT_SECRET_KEY`), or every AI provider failed. |

`SMTP_ERROR` exists in the error code list but no route returns it.

For schema validation errors (`400`), `message` is the validation error text
produced by Elysia [unverified: its exact format]. A request body that is not
valid JSON may currently answer `500 INTERNAL_ERROR` instead of `400`
[unverified: not run; the global error handler maps errors other than
validation and not-found to 500].

The `/api/identity` routes are Better Auth's and use its error format.
Service gateway calls return the service's own errors unchanged.

## Routes

"Auth" lists what the route checks. "Session admin" means a dashboard
session of a tenant `admin` or `owner`, or a platform admin. Role checks
apply to the key owner's tenant role for API keys.

### Health and docs

| Method | Path | Auth | Summary |
| --- | --- | --- | --- |
| GET | `/` | none | Health: `{name, status, checks: {database, redis}}`. `503` when the database or Redis does not answer within 2 seconds. |
| GET | `/health` | none | Same as `/`. |
| GET | `/live` | none | Liveness: `{"name": "@rinci/hub", "status": "healthy"}`. No dependency checks. |
| GET | `/openapi` | none | OpenAPI reference (HTML). |
| GET | `/openapi/json` | none | OpenAPI spec. |

Each `checks` entry is `{status, latencyMs, error?}` with `status`
`healthy` or `unhealthy` (the schema also allows `skipped`, which the code
does not produce).

### Identity (Better Auth)

| Method | Path | Auth | Summary |
| --- | --- | --- | --- |
| POST | `/api/identity/sign-up/email` | none | Create an account. |
| POST | `/api/identity/sign-in/email` | none | Sign in with email and password. |
| POST | `/api/identity/sign-in/social` | none | Start Google or GitHub sign-in. |
| GET | `/api/identity/callback/:provider` | none | OAuth callback. |
| POST | `/api/identity/sign-out` | session | Sign out. |
| GET | `/api/identity/get-session` | session | Current session. |
| GET | `/api/identity/list-sessions` | session | The user's sessions. |
| POST | `/api/identity/revoke-session`, `/revoke-sessions`, `/revoke-other-sessions` | session | End sessions. |
| GET | `/api/identity/verify-email` | none | Email verification link. |
| POST | `/api/identity/send-verification-email` | none | Resend the verification email. |
| POST | `/api/identity/request-password-reset` | none | Send a reset email. |
| GET | `/api/identity/reset-password/:token` | none | Reset link. |
| POST | `/api/identity/reset-password` | none | Set a new password with a token. |
| POST | `/api/identity/change-password` | session | Change the password. |
| POST | `/api/identity/update-user` | session | Change name or image. |
| GET | `/api/identity/list-accounts` | session | Linked accounts. |
| POST | `/api/identity/link-social`, `/unlink-account` | session | Link or unlink Google or GitHub. |
| GET | `/api/identity/error`, `/ok` | none | Status pages. |
| GET | `/api/identity/organization/get-invitation` | session | Read an invitation. |
| POST | `/api/identity/organization/accept-invitation`, `/reject-invitation` | session | Answer an invitation. |
| GET | `/api/identity/organization/list-user-invitations` | session | The user's invitations. |
| POST | `/api/identity/two-factor/enable` | session | Start two-factor setup (password). `403` when the `twoFactor` setting is off. |
| POST | `/api/identity/two-factor/get-totp-uri` | session | Show the authenticator URI again (password). |
| POST | `/api/identity/two-factor/verify-totp` | session, or the sign-in step | Check an authenticator code: finishes setup or a sign-in. |
| POST | `/api/identity/two-factor/verify-backup-code` | the sign-in step | Finish a sign-in with a backup code. |
| POST | `/api/identity/two-factor/generate-backup-codes` | session | Replace the backup codes (password). |
| POST | `/api/identity/two-factor/disable` | session | Turn two-factor off (password). |

Details: [Authentication](authentication.md#identity-routes) and
[Two-factor sign-in](authentication.md#two-factor-sign-in). Other paths
under `/api/identity/` answer `404`.

When the Turnstile sign-in setting is on, `sign-in/email`, `sign-up/email`
and `request-password-reset` need a Turnstile token in the
`x-captcha-response` header. See
[Cloudflare Turnstile](authentication.md#cloudflare-turnstile).

### Auth and API keys

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| GET | `/api/auth/me` | `user` | The caller, scopes and tenant. | [Authentication](authentication.md#check-a-key) |
| POST | `/api/auth/login` | API key or service key (no scope) | Same body as `me`; `401` for sessions. | [Authentication](authentication.md#check-a-key) |
| POST | `/api/auth/api-keys` | `user` | Create a key for the caller. | [Authentication](authentication.md#create-a-key) |
| POST | `/api/auth/api-keys/:id/renew` | `user`; key owner or tenant admin | Revoke and replace a key. | [Authentication](authentication.md#renew-a-key) |
| DELETE | `/api/auth/api-keys/:id` | `user`; key owner or tenant admin | Revoke a key. | [Authentication](authentication.md#revoke-a-key) |
| POST | `/api/auth/register` | any credential of a tenant admin (no scope) | Add a new user as member and issue them a key. | [Authentication](authentication.md#add-a-user-and-issue-a-key-in-one-step) |
| GET | `/api/auth/config` | none | Sign-in options for this install: methods, sign-up, first-run setup, Turnstile site key. | [Authentication](authentication.md#sign-in-settings) |
| GET | `/api/branding` | none | Branding set in Settings > Branding (`{}` when none). The dashboard reads it before its first render. | [Branding](branding.md#settings-in-the-dashboard) |

### Settings

Install-wide sign-in settings. Platform admins only (any credential, no
scope); others get `403 Platform admin access required`.

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| GET | `/api/settings/auth` | platform admin | Sign-in settings: `settings` (stored, or env defaults), `effective` (after missing keys switch Google, GitHub and Turnstile off), `integrations` (which keys are set) and `defaults` (from env). | [Authentication](authentication.md#sign-in-settings) |
| PUT | `/api/settings/auth` | platform admin | Change sign-in settings. Send only the fields to change. Answers like `GET`. `400` if no sign-in method would remain. | [Authentication](authentication.md#sign-in-settings) |
| GET | `/api/settings/branding` | platform admin | Branding set in the dashboard, and `updatedAt`. | [Branding](branding.md#settings-in-the-dashboard) |
| PUT | `/api/settings/branding` | platform admin | Replace it; `{}` resets. Same shape as `branding.json` without `footer`; images may be data URLs up to 256 KB. | [Branding](branding.md#settings-in-the-dashboard) |

```bash
curl -X PUT "$HUB_URL/api/settings/auth" \
  -H "Authorization: Bearer $SERVICE_KEY" -H "Content-Type: application/json" \
  -d '{"signUp": false, "allowedEmailDomains": ["acme.com"]}'
```

Fields: `emailPassword`, `signUp`, `google`, `github`,
`requireEmailVerification`, `allowedEmailDomains` (array of up to 50 domain
names), `blockLeakedPasswords`, `turnstile`, `twoFactor`, `keySignIn`.

### Cloudflare setup

The Cloudflare setup wizard (`apps/api/src/modules/cloudflare/`). Only a
signed-in platform admin or the service key; API keys get `403`. Guide:
[Cloudflare setup](self-hosting.md#cloudflare-setup-optional).

Every route except `POST /token` answers with the setup status:
`connected`, the chosen `account`, `zone` and `hostname`, the `tunnel`, the
`dns` record and the Turnstile `siteKey` once created, `tunnelTokenWritten`,
`publicUrl`, `publicUrlMatchesHostname`, and `nextSteps` (the `.env` lines
and Compose command still to apply). The API token and secrets are never
returned.

| Method | Path | Auth | Summary |
| --- | --- | --- | --- |
| GET | `/api/setup/cloudflare` | platform admin | Setup status. |
| POST | `/api/setup/cloudflare/token` | platform admin | Body `{apiToken}`. Verifies the token, stores it encrypted, and answers `{accounts, zones}` it can reach. |
| DELETE | `/api/setup/cloudflare/token` | platform admin | Forgets the token. The tunnel, DNS record and Turnstile widget stay in Cloudflare and keep working. |
| POST | `/api/setup/cloudflare/target` | platform admin | Body `{accountId, zoneId, hostname}`. The hostname must be the zone apex or a name under it. |
| POST | `/api/setup/cloudflare/tunnel` | platform admin | Creates or reuses tunnel `rinci-hub-<hostname>`, routes the hostname to `http://web:8080`, creates a proxied `CNAME`, and writes the tunnel token to `CLOUDFLARE_TUNNEL_TOKEN_FILE`. `409` if `A` or `AAAA` records exist for the hostname. |
| POST | `/api/setup/cloudflare/dns` | platform admin | Body `{ip?, proxied?}`. Creates or updates an `A` (IPv4) or `AAAA` (IPv6) record. Without `ip` the server's public address is detected. `proxied` defaults to `true`. `409` if the hostname has a `CNAME` record. |
| POST | `/api/setup/cloudflare/turnstile` | platform admin | Creates or reuses a Turnstile widget for the hostname, stores its keys (secret encrypted) and turns the Turnstile sign-in check on. `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in the environment take precedence. |

Errors: `400` for invalid input or when Cloudflare refuses the request
(with Cloudflare's message), `409` for conflicting DNS records, `502` when
Cloudflare fails or rate-limits, `503` when `TENANT_SECRET_KEY` is not set,
and `500` when the tunnel token file cannot be written.

### Tenants

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| GET | `/api/tenants` | `user` (`?all=true`: platform admin) | Tenants of the caller. | [Tenants](tenants.md#list-tenants) |
| POST | `/api/tenants` | `user`; session or service key | Create a tenant. | [Tenants](tenants.md#create-a-tenant) |
| GET | `/api/tenants/current` | `user` | The current tenant. | [Tenants](tenants.md#read-and-update-the-current-tenant) |
| PATCH | `/api/tenants/current` | `user`; tenant admin | Rename, settings, status (platform admin). | [Tenants](tenants.md#read-and-update-the-current-tenant) |
| GET | `/api/tenants/current/members` | `user`; tenant admin | List members. | [Tenants](tenants.md#members) |
| POST | `/api/tenants/current/members` | `user`; tenant admin | Add a member or change their role. | [Tenants](tenants.md#add-a-member) |
| PATCH | `/api/tenants/current/members/:userId` | `user`; tenant admin | Change a role. | [Tenants](tenants.md#change-a-role) |
| DELETE | `/api/tenants/current/members/:userId` | `user`; tenant admin | Remove a member and revoke their keys. | [Tenants](tenants.md#remove-a-member) |
| GET | `/api/tenants/current/invitations` | `user`; tenant admin | Pending invitations. | [Tenants](tenants.md#invitations) |
| POST | `/api/tenants/current/invitations` | `user`; tenant admin session only | Invite by email. | [Tenants](tenants.md#invitations) |
| DELETE | `/api/tenants/current/invitations/:id` | `user`; tenant admin session only | Cancel an invitation. | [Tenants](tenants.md#invitations) |
| GET | `/api/tenants/current/domains` | `user` | Sender domains. | [Tenants](tenants.md#sender-domains) |
| POST | `/api/tenants/current/domains` | `user`; tenant admin | Claim a domain. | [Tenants](tenants.md#sender-domains) |
| POST | `/api/tenants/current/domains/:id/verify` | `user`; tenant admin | Verify by DNS TXT. | [Tenants](tenants.md#sender-domains) |
| DELETE | `/api/tenants/current/domains/:id` | `user`; tenant admin | Remove a domain. | [Tenants](tenants.md#sender-domains) |
| GET | `/api/tenants/current/email-providers` | `user`; tenant admin | Tenant email providers. | [Tenants](tenants.md#tenant-email-providers) |
| POST | `/api/tenants/current/email-providers` | `user`; tenant admin | Add a provider. | [Tenants](tenants.md#tenant-email-providers) |
| PATCH | `/api/tenants/current/email-providers/:id` | `user`; tenant admin | Update a provider. | [Tenants](tenants.md#tenant-email-providers) |
| DELETE | `/api/tenants/current/email-providers/:id` | `user`; tenant admin | Delete a provider. | [Tenants](tenants.md#tenant-email-providers) |
| POST | `/api/tenants/current/email-providers/:id/test` | `emails:send` or session; tenant admin | Send one test email through this provider now (no queue, no fallback). | [Tenants](tenants.md#test-a-provider) |

### Email

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| POST | `/api/emails/send` | `emails:send` or session admin | Queue an email (hub format). | [Email](email.md#post-apiemailssend) |
| POST | `/api/emails` | `emails:send` or session admin | Queue an email (Resend-compatible). | [Email](email.md#post-apiemails-resend-compatible) |
| GET | `/api/emails/providers` | any credential | Platform provider status. | [Email](email.md#get-apiemailsproviders) |
| PUT | `/api/emails/providers` | platform admin | Platform provider order and switches. | [Email](email.md#put-apiemailsproviders) |

`POST /api/emails` and `POST /api/emails/send` also take
`template: { id, variables }` instead of the subject and body. See
[Email templates](email-templates.md#sending-with-a-template).

### Email templates

"Read" is a tenant member's session or an API key with `user` or
`emails:send`. "Change" is the `user` scope and a tenant admin.

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| GET | `/api/templates` | read | List templates. | [Email templates](email-templates.md#routes) |
| POST | `/api/templates` | change | Create a template. | [Email templates](email-templates.md#create) |
| GET | `/api/templates/:idOrSlug` | read | One template. | [Email templates](email-templates.md#routes) |
| PATCH | `/api/templates/:id` | change | Update; `version` goes up by one (not for a move alone). | [Email templates](email-templates.md#routes) |
| DELETE | `/api/templates/:id` | change | Delete a template. | [Email templates](email-templates.md#routes) |
| POST | `/api/templates/:id/duplicate` | change | Copy under a new slug. | [Email templates](email-templates.md#routes) |
| POST | `/api/templates/:idOrSlug/render` | read | Render with variables; `422` when required ones are missing. | [Email templates](email-templates.md#render) |
| POST | `/api/templates/preview` | read | Render unsaved content. | [Email templates](email-templates.md#preview) |
| GET | `/api/templates/library` | read | Starter templates (not stored). | [Email templates](email-templates.md#starter-library) |
| POST | `/api/templates/library/:key` | change | Copy a starter template into the tenant. | [Email templates](email-templates.md#starter-library) |
| GET | `/api/template-folders` | read | Folders with template counts. | [Email templates](email-templates.md#folders) |
| POST | `/api/template-folders` | change | Create a folder. | [Email templates](email-templates.md#folders) |
| PATCH | `/api/template-folders/:id` | change | Rename a folder. | [Email templates](email-templates.md#folders) |
| DELETE | `/api/template-folders/:id` | change | Delete a folder; its templates are kept. | [Email templates](email-templates.md#folders) |

### Tasks

| Method | Path | Auth | Summary |
| --- | --- | --- | --- |
| POST | `/api/tasks` | `tasks:enqueue` | Queue a webhook or Telegram task, at once, after a delay, or on a schedule (`delaySeconds`, `cron`, `everyMinutes` or `offsetsBeforeEnd`). Answers `{"queued": true}`. |

Tasks have no page in this set of docs yet; the request schema is in the
OpenAPI reference.

### AI gateway

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| POST | `/api/ai/chat` | `ai:invoke` or session admin | Chat completion. | [AI gateway](ai-gateway.md#chat) |
| POST | `/api/ai/chat/stream` | `ai:invoke` or session admin | Streaming chat (SSE). | [AI gateway](ai-gateway.md#streaming) |
| GET | `/api/ai/models` | `user` | Providers and models the tenant can use. | [AI gateway](ai-gateway.md#models-available-to-the-tenant) |
| GET | `/api/ai/providers` | `user`; tenant admin | Tenant AI providers. | [AI gateway](ai-gateway.md#tenant-ai-providers) |
| POST | `/api/ai/providers` | `user`; tenant admin | Add a provider. | [AI gateway](ai-gateway.md#tenant-ai-providers) |
| PATCH | `/api/ai/providers/:id` | `user`; tenant admin | Update a provider. | [AI gateway](ai-gateway.md#tenant-ai-providers) |
| DELETE | `/api/ai/providers/:id` | `user`; tenant admin | Delete a provider. | [AI gateway](ai-gateway.md#tenant-ai-providers) |

### Service gateway

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| GET | `/api/services/catalog` | `user` | Service presets. | [Services](services.md) |
| GET | `/api/services/accounts` | `user` | Tenant service accounts. | [Services](services.md#accounts) |
| POST | `/api/services/accounts` | `user`; tenant admin | Add an account. | [Services](services.md#accounts) |
| PATCH | `/api/services/accounts/:id` | `user`; tenant admin | Update an account. | [Services](services.md#accounts) |
| DELETE | `/api/services/accounts/:id` | `user`; tenant admin | Delete an account. | [Services](services.md#accounts) |
| any | `/api/services/:service/*` | `services:invoke` or session admin | Pass a call through to the service. | [Services](services.md) |

### Workflows

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| POST | `/api/workflows/validate` | `user` or `workflows:run` | Check a definition. | [Workflows](workflows.md#validate) |
| GET | `/api/workflows` | `user` or `workflows:run` | List workflows. | [Workflows](workflows.md#list-read-update-delete) |
| POST | `/api/workflows` | `user` or `workflows:run`; tenant admin | Create a workflow. | [Workflows](workflows.md#create) |
| GET | `/api/workflows/:id` | `user` or `workflows:run` | Read a workflow. | [Workflows](workflows.md#list-read-update-delete) |
| PATCH | `/api/workflows/:id` | `user` or `workflows:run`; tenant admin | Update a workflow. | [Workflows](workflows.md#list-read-update-delete) |
| DELETE | `/api/workflows/:id` | `user` or `workflows:run`; tenant admin | Delete a workflow with its schedule and runs. | [Workflows](workflows.md#list-read-update-delete) |
| POST | `/api/workflows/:id/runs` | `workflows:run` or session admin | Start a run. | [Workflows](workflows.md#start-a-run) |
| GET | `/api/workflows/:id/runs` | `user` or `workflows:run` | Runs of a workflow. | [Workflows](workflows.md#list-and-read-runs) |
| GET | `/api/workflows/runs` | `user` or `workflows:run` | Recent runs. | [Workflows](workflows.md#list-and-read-runs) |
| GET | `/api/workflows/runs/:runId` | `user` or `workflows:run` | One run. | [Workflows](workflows.md#list-and-read-runs) |
| POST | `/api/workflows/runs/:runId/cancel` | `workflows:run` or session admin | Cancel a run. | [Workflows](workflows.md#cancel-a-run) |

### Usage

| Method | Path | Auth | Summary | Details |
| --- | --- | --- | --- | --- |
| GET | `/api/usage` | `user` | Metered usage and the AI token window. | [Usage and limits](usage-and-limits.md#get-apiusage) |
| GET | `/api/usage/ai` | `user` | AI gateway statistics: calls, failures, fallbacks, tokens, cost and latency per model and provider, over time, and the top errors. | [Usage and limits](usage-and-limits.md#get-apiusageai) |

### Dashboard data

These routes feed the dashboard. `scope` is `mine` (default: the caller's own
activity) or `all` (the whole tenant; tenant admin).

| Method | Path | Auth | Summary |
| --- | --- | --- | --- |
| GET | `/api/dashboard` | `user` | Totals (requests, errors, emails, failed emails; all time and 24 hours) and recent API usage events. |
| GET | `/api/dashboard/analytics` | `user` | Request and email breakdowns: by status, by provider, top routes, failure rate. |
| GET | `/api/dashboard/usage` | `user` | API usage events (method, path, status, duration, key, IP). |
| GET | `/api/dashboard/logs` | `user` | Application logs of the tenant. |
| GET | `/api/dashboard/email-events` | `user` | Email events (`queued`, `processing`, `sent`, `failed`). See [Email](email.md#tracking-delivery). |
| POST | `/api/dashboard/email-events/:id/resend` | `emails:send` or session admin | Send a failed email again. Members only their own events. Answers `{"queued": true, "sourceEventId": "..."}`. |
| GET | `/api/dashboard/users` | tenant admin (no scope) | Tenant users with key, request and email counts. |
| GET | `/api/dashboard/api-keys` | tenant admin (no scope) | Tenant API keys without tokens. |
| GET | `/api/dashboard/stream` | `user` | Realtime change signals (server-sent events). See below. |

#### Event stream

`GET /api/dashboard/stream` keeps the connection open and sends server-sent
events for the caller's current tenant, chosen like the other dashboard
routes (API key tenant, or `x-tenant-id` for session and service-key
callers). Authenticate with the session cookie or `Authorization: Bearer`.

- Headers: `content-type: text/event-stream; charset=utf-8`,
  `cache-control: no-cache, no-transform`, `x-accel-buffering: no`,
  `connection: keep-alive`.
- First `retry: 3000`, then `event: ready` with
  `{"v":1,"tenantId":"...","scope":"mine"}` (`"all"` for admins) once the
  subscription is active.
- Then one event per signal: `event: email`, `log`, `usage` or `workflow`,
  with data `{"v":1,"type":"email","tenantId":"...","userId":"...","id":"...","status":"sent","at":"..."}`.
  `userId`, `id` and `status` are optional. Signals carry no content: fetch
  the data from the other dashboard routes.
- A comment line `: ping` every 25 seconds keeps proxies from closing an idle
  connection.
- Members only receive signals for their own activity (`userId` is theirs).
  Tenant admins and owners and platform admins receive every signal of the
  tenant. Usage signals are limited to one per second per tenant and user.
- `429` when the user already has 5 open streams on the same API process.
  `503` when Redis is not available; poll the other routes instead.

```bash
curl -N -H "Authorization: Bearer $HUB_API_KEY" https://hub.example.com/api/dashboard/stream
```

## Related

- [Getting started](getting-started.md)
- [Authentication](authentication.md)
- [Tenants](tenants.md)
- [Email](email.md)
- [Email templates](email-templates.md)
- [AI gateway](ai-gateway.md)
- [Services](services.md)
- [Workflows](workflows.md)
- [Usage and limits](usage-and-limits.md)
