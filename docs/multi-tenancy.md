# Multi-tenancy, sending domains and logging

Hub serves many organizations ("tenants") from one deployment. Every API
key, usage event, auth event, application log and email event belongs to one
tenant, and every query reads only the current tenant's rows.

## Concepts

| Thing | What it is |
| --- | --- |
| Tenant | An organization, addressed by id or `slug`. Stored as a Better Auth organization on the same tables. |
| Member | A user in a tenant with role `owner`, `admin` or `member`. A user can belong to many tenants. |
| Platform admin | A user whose global role is `admin`, `manager` or `service` (the service key). Can act on any tenant and change platform settings. |
| Sender domain | A domain the tenant proved it owns by DNS. New tenants can only send from verified domains (subdomains included). Only a verified domain is unique across tenants: an unverified claim does not block the real owner. |
| Tenant provider | The tenant's own SMTP, Zoho SMTP or Resend account. Credentials are encrypted at rest with `TENANT_SECRET_KEY`. |

The `default` tenant (`00000000-0000-4000-8000-000000000001`) holds all data
that existed before multi-tenancy and keeps the old behaviour: it may use the
platform providers from env, send from any address, use ad-hoc SMTP, and call
in-cluster webhook URLs.

## Which tenant does a request act on?

1. **API key** – always the tenant the key was created in. Sending a
   different `x-tenant-id` returns `403`. If the key's owner is removed from
   the tenant the key stops working (and removal revokes it).
2. **Session (signed-in user) / service key** – the tenant named by
   `x-tenant-id` (id or slug). Users must be members; platform admins may
   pick any tenant. Without the header, users get their first tenant, and the
   service key gets `default`.
3. **Signed-in users with a verified email** and no membership automatically
   join, as `member`, a tenant that has verified their email's domain.

Suspended tenants get `403` on every request and their queued emails fail.

## Sign-in (Better Auth)

Dashboard users sign in with [Better Auth](https://www.better-auth.com),
mounted at `/api/identity`. Trusted SSO headers (Cloudflare Access) no longer
authenticate anything.

- **Email + password** – email verification is required; passwords are reset
  by email. `AUTH_DISABLE_SIGNUP=true` turns off self sign-up (invitations and
  social sign-in still work).
- **Google / GitHub** – enabled when `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`
  (or the `GITHUB_*` pair) are set. Callback URLs:
  `{BETTER_AUTH_URL}/api/identity/callback/google` and `.../callback/github`.
- **Sessions** are cookies. With the dashboard and API on different
  subdomains, set `AUTH_COOKIE_DOMAIN` (e.g. `rin.ci`) and list the dashboard
  origin(s) in `AUTH_TRUSTED_ORIGINS`.
- **Existing users** have no password: they sign in with Google/GitHub using
  the same email (accounts link automatically) or use "Forgot password".
- **API keys** (`hub_...`) are verified by Better Auth's api-key plugin;
  existing keys keep working. Bearer API keys and the service key remain the
  way machine clients authenticate.

Other settings: `BETTER_AUTH_URL` (public API URL), `BETTER_AUTH_SECRET`
(32+ chars, required in production, keep it stable) and `DASHBOARD_URL`
(links in emails).

### Invitations

Tenant admins invite people by email. Sending and cancelling need a signed-in
dashboard session (API keys and the service key get `403`):

| Endpoint | |
| --- | --- |
| `GET /api/tenants/current/invitations` | Pending invitations |
| `POST /api/tenants/current/invitations` | `{"email": "...", "role": "member"}` – sends an accept link |
| `DELETE /api/tenants/current/invitations/:id` | Cancel an invitation |

The email links to `{DASHBOARD_URL}/#/invite/<id>`; invitations expire after
7 days.

## Roles

| Action | member | admin | owner | platform admin |
| --- | :-: | :-: | :-: | :-: |
| Send email / queue tasks (with scope) | ✓ | ✓ | ✓ | ✓ |
| Own dashboard data (`scope=mine`) | ✓ | ✓ | ✓ | ✓ |
| Tenant-wide data (`scope=all`), users, API key inventory | | ✓ | ✓ | ✓ |
| Members, domains, tenant providers | | ✓ | ✓ | ✓ |
| Grant or remove `owner` | | | ✓ | ✓ |
| Create `*`-scope API keys | | ✓ | ✓ | ✓ |
| Tenant status, rate limits, platform-provider fallback, ad-hoc SMTP | | | | ✓ |
| Platform provider routing (`PUT /api/emails/providers`) | | | | ✓ |

A tenant always keeps at least one owner.

## Setting up a tenant

```bash
HUB=https://hub.rin.ci

# 1. Create the tenant (signed-in user or service key). The caller becomes owner.
curl -X POST $HUB/api/tenants -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" -d '{"name":"Acme","slug":"acme"}'

# 2. Claim a sender domain. The response contains the TXT record to publish:
#    _rinci-hub.acme.com  TXT  "rinci-hub-verify=<token>"
curl -X POST $HUB/api/tenants/current/domains -H "Authorization: Bearer $SERVICE_KEY" \
  -H "x-tenant-id: acme" -H "Content-Type: application/json" -d '{"domain":"acme.com"}'

# 3. After DNS propagates, verify it.
curl -X POST $HUB/api/tenants/current/domains/<domainId>/verify \
  -H "Authorization: Bearer $SERVICE_KEY" -H "x-tenant-id: acme"

# 4. Add the tenant's own provider (password / API key goes in "secret").
curl -X POST $HUB/api/tenants/current/email-providers -H "Authorization: Bearer $SERVICE_KEY" \
  -H "x-tenant-id: acme" -H "Content-Type: application/json" -d '{
    "name": "acme-smtp", "type": "smtp", "priority": 0,
    "config": {"host": "smtp.acme.com", "port": 587, "user": "mailer@acme.com", "defaultFrom": "noreply@acme.com"},
    "secret": "<smtp password>"
  }'

# 5. Add existing users and issue keys (email invitations: see Sign-in above).
curl -X POST $HUB/api/tenants/current/members -H "Authorization: Bearer $SERVICE_KEY" \
  -H "x-tenant-id: acme" -H "Content-Type: application/json" -d '{"email":"dev@acme.com","role":"admin"}'
curl -X POST $HUB/api/auth/register -H "Authorization: Bearer $SERVICE_KEY" \
  -H "x-tenant-id: acme" -H "Content-Type: application/json" \
  -d '{"email":"app@acme.com","scopes":["emails:send"]}'
```

The dashboard has the same controls (plus invitations) on the **Tenant** page and a tenant
switcher in the header.

## How email is delivered

1. The API checks the tenant's policy before queueing: ad-hoc SMTP allowed?
   `From` domain verified? Under the tenant's emails-per-minute budget?
2. The job carries `tenantId`. The worker tries the tenant's enabled
   providers in `priority` order (lowest first).
3. If the tenant has no usable provider and `allowPlatformProviders` is on,
   the platform providers (env `SMTP_*`, `ZOHO_*`, `RESEND_*`) are used.
4. Policy failures (unverified sender, no providers, suspended tenant) fail
   the job once without retries; provider errors are retried by BullMQ.

Every email event records `tenantId` and, for tenant providers, `providerId`.

## Limits

| Limit | Default | Where |
| --- | --- | --- |
| Requests per API key / user | 120 per minute | fixed |
| Requests per tenant | `TENANT_DEFAULT_REQUESTS_PER_MINUTE` (600) | `settings.requestsPerMinute` |
| Emails accepted per tenant | `TENANT_DEFAULT_EMAILS_PER_MINUTE` (120) | `settings.emailsPerMinute` |
| Tenants a user may own | `TENANT_MAX_OWNED_PER_USER` (5) | env |

Rate-limit headers: `x-auth-ratelimit-*` (key/user) and
`x-tenant-ratelimit-*` (tenant). `429` responses include `retry-after`.

## Isolation details

- Idempotency keys, cron scheduler ids and event-reminder job ids are
  namespaced by tenant, so two tenants using the same key never collide.
- Task webhooks from tenants other than `default` must resolve to public
  IP addresses (no loopback, private, link-local or cluster-local targets)
  and do not follow redirects.
- Tenant provider secrets are encrypted with AES-256-GCM and bound to their
  tenant and provider id; they are never returned by the API or logged.

## Logging

All services log JSON lines to stdout (pretty output only when running
interactively outside production, or with `LOG_PRETTY=true`).

Each line includes `service`, `env`, `level`, `time`, `msg`, and the context
of the request or job it belongs to:

| Field | Set when |
| --- | --- |
| `requestId` | every request; taken from a safe `x-request-id` header or generated, returned in the `x-request-id` response header, and carried into queued jobs |
| `method`, `path` | HTTP requests |
| `tenantId`, `userId`, `apiKeyId` | after authentication, and in the worker |
| `queue`, `jobId` | worker jobs |

Example:

```json
{"level":"info","time":"2026-12-10T06:58:26.863Z","service":"hub-api","env":"production","queue":"email","jobId":"email_1d57…","requestId":"9faf9242-…","tenantId":"b3f206cf-…","userId":"fe823d22-…","messageId":"<…@acme.com>","providerId":"af085f5d-…","msg":"Email relayed through tenant SMTP"}
```

- One `Request completed` line per request with `statusCode` and
  `durationMs` (health probes log at `debug`).
- Errors are logged once with the serialized error; 5xx responses and
  permanently failed jobs are also stored in `app_logs` with the tenant, so
  tenant admins see them on the dashboard's Logs page (`LOG_TO_DATABASE`).
- Passwords, tokens, API keys, secrets, cookies and authorization headers are
  redacted (`[REDACTED]`).
- Error responses include `requestId`; search the logs for it.

Settings: `LOG_LEVEL` (`trace`…`fatal`, `silent`; default `info` in
production), `LOG_PRETTY`, `LOG_TO_DATABASE`, `NODE_ENV`.

## Upgrading an existing deployment

1. Set `TENANT_SECRET_KEY` (32+ random characters) in `api-secret` for both
   the API and the worker. Keep it stable.
2. Set the Better Auth settings (see [Sign-in](#sign-in-better-auth)):
   `BETTER_AUTH_SECRET` in `api-secret`, `BETTER_AUTH_URL`, `DASHBOARD_URL`,
   `AUTH_TRUSTED_ORIGINS` and `AUTH_COOKIE_DOMAIN` in `api-config`, and the
   Google/GitHub client ids (config) and secrets (secret) if used. Remove the
   old `AUTH_SSO_*`, `AUTH_AUTO_PROVISION_SSO_USERS` and
   `AUTH_TRUST_SSO_HEADERS` settings.
3. Let the email and task queues drain, then deploy. The `migrate` init
   container (`bun run src/db/migrate.ts`) runs before the API and worker
   start: it applies pending migrations and converts legacy BullMQ
   repeatable cron tasks to Job Schedulers (their ids now include the tenant
   id). Migration `0004_multi_tenancy` creates the tenant tables and moves
   all existing users, keys and events into `default` (`admin`/`service` →
   owner, `manager` → admin, `user` → member); migration `0005` converts
   existing API key hashes for Better Auth. Locally, run `bun run db:migrate`.
4. Clients that only use API keys need no change. Signed-in users and
   service-key callers that work with a tenant other than `default` send
   `x-tenant-id`.
