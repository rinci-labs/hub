# Architecture

How Rinci Hub is put together: the processes, how a request flows through
them, how tenants are separated, where data and secrets live, and how the
dashboard works. File paths are relative to the repository root.

Related pages: [configuration](configuration.md), [development](development.md),
[self-hosting](self-hosting.md), [tenants](tenants.md).

## Components

| Component | Code | Runs as | Job |
| --- | --- | --- | --- |
| API | `apps/api/src/index.ts` | Bun HTTP server (Elysia) | Authenticates callers, applies tenant policy and quotas, serves the AI and service gateways directly, and puts email, task and workflow work on queues. |
| Worker | `apps/api/src/infra/worker.ts` | BullMQ workers in a Bun process | Consumes the `{email}`, `{task}` and `{workflow}` queues and talks to providers. Same image and code as the API, different entry point. |
| Migrate | `apps/api/src/db/migrate.ts` | One-shot job | Applies SQL migrations under an advisory lock and converts legacy queue schedules. Runs before the API and worker on every deploy. |
| Postgres | `apps/api/src/db/schema.ts`, `apps/api/drizzle/` | Database | Users, tenants, keys, providers, workflows, runs, events, usage and logs. Accessed through Drizzle ORM and `postgres-js`. |
| Valkey / Redis | `apps/api/src/libs/redis.ts`, `libs/queue.ts` | Redis-protocol server | Queues, job schedulers, rate-limit counters and the platform email routing. |
| Dashboard | `apps/dashboard/` | Static files | React single-page app: landing page, sign-in, docs and the dashboard. Talks to the API over HTTP. |
| Web proxy | `deploy/Caddyfile` | Caddy (self-host only) | Serves the dashboard and branding, proxies API paths, terminates TLS. |
| API client | `packages/api-client/` | Library | Typed Eden client built from the API's `App` type; used by the dashboard. |
| Redis gateway | `apps/redis-gateway/` | Separate Bun service | Token-scoped HTTP access to Redis clusters. Not used by the API, Compose or the Kubernetes manifests. |

```mermaid
flowchart LR
  user[Browser] -->|HTTPS| web[Caddy: dashboard + /branding]
  client[API client] -->|HTTPS| web
  web -->|/api, /health, /live, /openapi| api[API]
  api --> pg[(Postgres)]
  api --> vk[(Valkey)]
  worker[Worker] --> vk
  worker --> pg
  migrate[migrate job] --> pg
  migrate --> vk
  api -->|AI calls, service gateway| ext[Outside providers]
  worker -->|SMTP, Resend, SES, ACS, webhooks, AI, HTTP steps| ext
```

In the self-hosted stack, the optional `cloudflared` container (Compose
profile `tunnel`) can carry public traffic instead of open ports. The
Cloudflare setup wizard (`apps/api/src/modules/cloudflare/`, routes under
`/api/setup/cloudflare`) uses an API token the admin pastes to create the
tunnel, DNS records and a Turnstile widget. It stores that token and the
Turnstile secret encrypted in `platform_settings`, and writes the tunnel
token to a file on the shared `cloudflared-token` volume. `cloudflared`
reads the file and connects out to Cloudflare, which sends requests to
Caddy on `web:8080`. See [Cloudflare setup](self-hosting.md#cloudflare-setup-optional).

In the hosted setup there is no Caddy: a Cloudflare Tunnel and Coolify's
proxy route to the API, and the dashboard is on Cloudflare Pages. See
[Cloudflare Pages and Coolify](deployment-coolify.md).

## Request flow

Every request goes through the same layers (`apps/api/src/core/server.ts`,
`apps/api/src/middleware/`).

1. **Context.** `Bun.serve` wraps the request in an AsyncLocalStorage
   context with a `requestId` (a safe `x-request-id` header,
   `[A-Za-z0-9._:-]{1,128}`, or a new id). Every log line carries it, and the
   response returns it in `x-request-id`.
2. **Public routes.** `/`, `/health` (Postgres and Redis ping), `/live`,
   `/openapi` and `/favicon.ico` need no authentication.
3. **CORS.** Allowed origins are a built-in list plus `AUTH_TRUSTED_ORIGINS`,
   with credentials.
4. **Identity routes.** `/api/identity/*` goes to Better Auth, but only paths
   on an allow list (sign-up, sign-in, sign-out, OAuth callbacks, sessions,
   email verification, password reset and change, account linking,
   invitation accept and reject, two-factor). Every other Better Auth path
   returns `404`.
5. **Module routes** under `/api`. Each controller uses the `authHub` plugin:
   - per-IP limit (120 per minute) when a client IP header is present;
   - the `auth` macro resolves the caller, in this order: `SERVICE_KEY`
     (compared as SHA-256 digests in constant time), a `hub_...` API key
     (verified by Better Auth's api-key plugin), then a Better Auth session
     cookie. No match is `401` and an `auth_failed` event;
   - the tenant is resolved (see [Tenancy](#tenancy-model)), and the
     per-identity (120 per minute) and per-tenant limits are applied;
   - the handler checks scopes and roles (`AuthManager.requireScope`,
     `requireTenantRole`, `requirePlatformAdmin`).
6. **Module code.** The service applies tenant policy and quotas, the
   repository runs tenant-scoped queries, and work that may take time is
   queued.
7. **After the response.** Every authenticated request is written to
   `api_usage_events`. Errors go through one handler that returns
   `{ error, code, message, timestamp, path, requestId }`
   (`apps/api/src/libs/errors.ts`); 5xx errors are also stored in `app_logs`
   when `LOG_TO_DATABASE` is on.

Security headers on API responses: `x-content-type-options: nosniff`,
`x-frame-options: DENY`, `referrer-policy: no-referrer`, a restrictive
`permissions-policy` and `cache-control: no-store`.

### Sign-in settings and Better Auth

Sign-in options (methods, sign-up, email verification, allowed domains,
Turnstile, leaked-password check, two-factor) are install-wide settings.
`AuthSettingsStore` (`apps/api/src/modules/settings/store.ts`) keeps them in
memory: the env `AUTH_*` values until a platform admin saves a change, then
the row `auth` of the `platform_settings` table. Each API process loads the
row at startup and re-reads it every 15 seconds, so all replicas follow a
change within 15 seconds without Redis. Better Auth fixes its options when it
is built, so `getAuth()` (`apps/api/src/libs/auth.ts`) compares the effective
settings with those of the current instance and builds a new instance when
they differ. Sessions, accounts and two-factor secrets live in Postgres, so
the swap signs nobody out. The worker does not use these settings. See
[authentication](authentication.md#sign-in-settings).

### Synchronous and queued work

| Channel | Route | Done where |
| --- | --- | --- |
| AI chat | `POST /api/ai/chat`, `/api/ai/chat/stream` | In the API request. Tries the tenant's providers, then platform providers when allowed. |
| Service gateway | `/api/services/<service>/*` | In the API request. Tries the tenant's accounts in order, failing over on `401`, `402`, `403`, `429` and (for safe methods) `5xx`. |
| Email | `POST /api/emails`, `POST /api/emails/send` | Policy and quota checked in the API, then queued on `{email}`; delivered by the worker. |
| Tasks | `POST /api/tasks` | Queued on `{task}` as one-off, delayed or cron jobs; webhooks called by the worker. |
| Workflows | `POST /api/workflows/:id/runs`, schedules | Run row created in Postgres, job queued on `{workflow}`; executed by the worker. |

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant R as Valkey
  participant W as Worker
  participant P as Email provider
  participant D as Postgres
  C->>A: POST /api/emails (Bearer hub_...)
  A->>A: auth, tenant, limits, scope emails:send
  A->>A: sender domain check, emails-per-minute quota
  A->>R: add job to {email}
  A->>D: email_events: queued
  A-->>C: { id, queued: true }
  W->>R: take job (rate limited)
  W->>D: load tenant, providers, verified domains
  W->>W: decrypt tenant provider secret
  W->>P: send (next provider on failure)
  W->>D: email_events: processing, sent or failed
  W->>D: usage_records: kind email
```

## Tenancy model

| Concept | Stored in | Notes |
| --- | --- | --- |
| Tenant | `tenants` | An organization, addressed by id or slug. Also Better Auth's "organization". Has `status` (`active`, `suspended`) and a `settings` object. |
| Member | `tenant_members` | A user in a tenant with role `owner`, `admin` or `member`. |
| User | `users` | Global `role`: `user`, `admin`, `manager` or `service`. `admin`, `manager` and `service` are **platform admins**. |
| Default tenant | id `00000000-0000-4000-8000-000000000001`, slug `default` | Created by migration `0004_multi_tenancy`. Trusted: uses platform providers, any sender, ad-hoc SMTP, private network addresses. |
| Invitation | `tenant_invitations` | Sent by email, valid 7 days, accepted at `/#/invite/<id>`. |
| Sender domain | `tenant_domains` | Proven by a DNS TXT record. New tenants can only send from verified domains and their subdomains. |

Which tenant a request acts on (`apps/api/src/modules/auth/service.ts`):

1. An **API key** acts on the tenant it was created in. An `x-tenant-id`
   naming another tenant is `403`. The key stops working if its owner leaves
   the tenant.
2. A **session or the service key** acts on the tenant named by
   `x-tenant-id` (id or slug). Members only; platform admins may pick any
   tenant and act as `owner`. Without the header, users get their first
   active tenant and the service key gets `default`.
3. A signed-in user with a verified email and no membership joins, as
   `member`, a tenant that verified their email's domain.

A suspended tenant gets `403` on every request, and its queued jobs fail
without retries.

Policy flags and limits are per tenant, with env defaults
([configuration](configuration.md#tenant-settings)). Every repository query
on tenant data filters by the tenant id from the authenticated context.
Idempotency keys, scheduler ids and reminder job ids include the tenant id,
so tenants never collide.

## How secrets are stored

| Secret | Storage |
| --- | --- |
| Tenant email provider passwords, Resend keys, SES secret access keys and ACS access keys (`tenant_email_providers`), tenant AI provider keys (`tenant_ai_providers`), service gateway account keys (`tenant_service_accounts`) | Encrypted with `SecretBox` in `secretCiphertext`. Never returned by the API; responses show `hasSecret`. |
| API keys (`api_keys`) | Hashed by Better Auth (`keyHash`). Only the prefix (`keyPrefix`) is kept readable. The full key is shown once, at creation. |
| Sessions (`auth_sessions`) | Better Auth session rows, referenced by a signed cookie. |
| Passwords (`auth_accounts.password`) | Hashed by Better Auth [unverified: hashing is Better Auth's default; the hub does not configure it]. |
| Cloudflare wizard API token and Turnstile secret (`platform_settings`, key `cloudflare`) | Encrypted with `SecretBox`, AAD `cloudflare-token` and `cloudflare-turnstile-secret:<siteKey>`. Never returned by the API. |
| Cloudflare tunnel token | Plain file at `CLOUDFLARE_TUNNEL_TOKEN_FILE`, on the `cloudflared-token` volume, so `cloudflared` can read it. |
| `SERVICE_KEY`, platform provider keys | Environment only, never in the database. |

`SecretBox` (`apps/api/src/libs/secrets.ts`):

- **Cipher:** AES-256-GCM with a random 12-byte IV per encryption and a
  16-byte authentication tag.
- **Key:** SHA-256 of `TENANT_SECRET_KEY` (which must be 32 characters or
  more). Any change to the value, even one character, gives a different key.
- **Format:** `v1.<iv>.<tag>.<ciphertext>`, each part base64url.
- **Associated data (AAD)** binds each ciphertext to its tenant and row:

  | Row type | AAD |
  | --- | --- |
  | Tenant email provider | `tenant-provider:<tenantId>:<providerId>` |
  | Tenant AI provider | `tenant-ai-provider:<tenantId>:<providerId>` |
  | Service account | `tenant-service-account:<tenantId>:<accountId>` |

  A ciphertext copied to another row or tenant fails authentication and
  cannot be decrypted.
- **Use:** secrets are decrypted only in memory, for the call that needs
  them. If decryption fails (wrong key or tampered data), email routing logs
  the error and skips that provider; AI and service calls fail.

There is no key rotation or re-encryption tool. Changing `TENANT_SECRET_KEY`
means re-entering every tenant secret.

## Queues and schedules

Queue names contain braces so each queue's keys stay in one Redis Cluster
hash slot (`apps/api/src/libs/queue-names.ts`).

| Queue | Producers | Worker concurrency | Notes |
| --- | --- | --- | --- |
| `{email}` | Email routes, auth emails, workflow `email` steps | `EMAIL_RATE_LIMIT_PER_SECOND`, with a limiter of that many jobs per second | Policy failures (unverified sender, no providers, suspended tenant) fail at once without retries. |
| `{task}` | `POST /api/tasks` | 5 | Webhook and Telegram tasks, cron schedules, event reminders. 15 s timeout, no redirects. |
| `{workflow}` | Workflow runs and workflow schedules | `WORKFLOW_CONCURRENCY` | 60 s lock, so long runs are not seen as stalled. |

Default job options (`apps/api/src/libs/queue.ts`): 3 attempts with
exponential backoff from 1 s; keep the last 100 completed jobs; keep failed
jobs for 24 hours, at most 500. The worker records a job in `app_logs` only
when it has used up its retries or failed with an unrecoverable error.

Schedules are BullMQ job schedulers stored in Valkey:

| Schedule | Scheduler id | Source of truth |
| --- | --- | --- |
| Task cron | `cron_<tenantId>_<key or hash>` (`:` replaced by `_`) | Valkey only. Re-sending the same task updates it in place. |
| Workflow cron | `wf_<workflowId>` | The workflow row in Postgres. Saving the workflow upserts or removes the scheduler. |
| Event reminders | `event_<tenantId>_<key>_<epoch ms>` | Chains of delayed jobs; each step queues the next. |

`migrate` converts legacy BullMQ 5 repeatable jobs into schedulers
(`apps/api/src/infra/migrate-legacy-schedules.ts`) on every run.

Other Valkey keys: rate-limit counters (prefixes `auth`, `auth-identity`,
`tenant-requests`, `tenant-emails`, `tenant-ai-requests`,
`tenant-ai-tokens`, `tenant-service-requests`) and the platform email
routing (`hub:email:providers:config`).

### Workflow execution

The worker loads the run, marks it running, and executes ready steps in
parallel (up to 8). Step state is saved after each change, so a run picked
up again after a crash skips finished steps. The run limit
(`WORKFLOW_MAX_RUN_MS`) counts from the first start. Steps run under the
tenant's own policy: sender checks, email and AI quotas, provider routing
and private-address rules. Details: [workflows](workflows.md).

## Metering and records

| Table | One row per | Written by |
| --- | --- | --- |
| `usage_records` | Metered unit of work: kind `email`, `ai`, `task`, `workflow` or `service`, with provider, model, tokens, cost (micro-USD from tenant pricing) and success | `UsageMeter.record` (`apps/api/src/modules/usage/meter.ts`), from the worker and the gateways. Recording never fails the work itself. |
| `api_usage_events` | Authenticated API request: method, path, status, duration, IP, user agent | `authHub` after each request, including `429`s |
| `email_events` | Email state change: `queued`, `processing`, `sent`, `failed`, with provider and message id | API (queued) and worker |
| `auth_events` | Sign-in, key creation and revocation, failed authentication | API |
| `app_logs` | 5xx errors, permanently failed jobs, tenant audit entries | API and worker |

`GET /api/usage?days=N` (1 to 90) summarizes `usage_records` per kind,
provider and model, plus a daily series and the tenant's current 24 h AI
token window. The AI token budget itself is enforced from Valkey counters,
not from this table.

Nothing prunes these tables. See
[self-hosting](self-hosting.md#data-growth).

## Realtime updates

The dashboard updates within about a second when an email changes status,
a log line or usage is recorded, or a workflow run changes. No page has to
be reloaded.

1. **Publish.** When the API or the worker writes one of these records, it
   publishes a small signal with Redis `PUBLISH` on the channel
   `hub:events:<tenantId>` (`apps/api/src/libs/events.ts`,
   `publishTenantEvent`). Writers: `AuthRepository.recordEmailEvent`
   (type `email`), `recordLog` (`log`), `recordUsage` and `UsageMeter.record`
   (`usage`), and workflow run creation, steps, finish and cancel in
   `modules/workflows/repository.ts` (`workflow`). Publishing is fire and
   forget: it never throws, never delays the write, and does nothing without
   Redis or without a tenant. A signal is only published after the write
   succeeded.
2. **Signal, not data.** The payload is
   `{"v":1,"type":"email","tenantId":"...","userId":"...","id":"...","status":"sent","at":"..."}`.
   `userId`, `id` (job id for emails, run id for workflows) and `status` are
   left out when unknown. Addresses, subjects, bodies and secrets are never
   sent.
3. **Coalescing.** Usage is recorded on every request, so usage signals are
   limited to one per second per tenant and user, plus one trailing signal
   at the end of the window. Requests to `/api/dashboard/*` publish no usage
   signal: the dashboard refetches those routes when it gets one, which
   would otherwise loop.
4. **Stream.** Each API process keeps one dedicated Redis subscriber
   connection (a subscribed connection cannot run other commands). It
   subscribes to a tenant's channel while at least one browser of that
   tenant is connected to `GET /api/dashboard/stream`, fans signals out in
   memory, and unsubscribes when the last one leaves. Because every process
   subscribes to Redis, signals published by the worker or by another API
   replica reach every browser.
5. **Dashboard.** `apps/dashboard/src/use-realtime.tsx` opens one stream per
   signed-in session and tenant with `fetch` (so bearer-token sign-ins work)
   and parses it (`apps/dashboard/src/realtime.ts`). Signals invalidate
   TanStack Query keys in batches (300 ms), and the pages refetch from the
   usual routes:

   | Signal | Query keys (prefixes) |
   | --- | --- |
   | `email` | `["dashboard", cacheKey, "email-events"]`, `["dashboard", cacheKey, "summary"]`, `["dashboard", cacheKey, "analytics"]` |
   | `log` | `["dashboard", cacheKey, "logs"]` |
   | `usage` | `["dashboard", cacheKey, "usage"]`, `["dashboard", cacheKey, "analytics"]`, `["dashboard", cacheKey, "summary"]`, `["usage", cacheKey]` |
   | `workflow` | `["workflows", cacheKey, "runs"]` |

   The stream is closed while the tab is hidden; when the tab is shown
   again, or the stream reconnects after a drop, all these keys are
   refetched once. Reconnects back off from the server's `retry` (3 s) up to
   30 s. A small dot next to the refresh button shows that the stream is
   live.
6. **Fallback.** When the API answers 204, 404 or 503 (no Redis, older API),
   or the stream fails three times in a row, the dashboard polls instead:
   email event lists refetch every 5 s while a loaded email is `queued` or
   `processing`, and not at all otherwise. Workflow runs already poll while
   a run is in flight. The dashboard asks for the stream again after 60 s.

## Outbound requests

Tenants other than `default` may only reach public addresses. Webhook URLs,
workflow `http` URLs, AI base URLs, service base URLs, SMTP hosts, Resend and ACS
endpoints are checked with `apps/api/src/libs/outbound.ts`: blocked host
names (`localhost`, `*.localhost`, `*.local`, `*.internal`), then DNS
resolution, then a check of every resolved address against private,
loopback, link-local, CGNAT, multicast and reserved ranges (IPv4 and IPv6,
including IPv4-mapped, NAT64 and 6to4 forms). Provider destinations are
checked when saved and again when used.

## Dashboard

A static React 19 app built with Vite (`apps/dashboard/`).

- **Hash routes.** The server only ever serves `index.html`; the route is in
  the URL hash (`apps/dashboard/src/paths.ts`):

  | Route | Page |
  | --- | --- |
  | `#/` (or empty) | Landing page (or sign-in when the landing is off) |
  | `#/sign-in` | Sign-in and sign-up |
  | `#/reset-password` | Password reset |
  | `#/invite/<id>` | Accept or decline an invitation |
  | `#/docs`, `#/docs/<slug>` | Public docs rendered from `docs/*.md` |
  | `#/overview`, `#/analytics`, `#/emails`, `#/usage`, `#/logs`, `#/ai`, `#/services`, `#/workflows`, `#/tenant`, `#/users`, `#/settings` | Dashboard pages (signed in) |

  Better Auth callbacks add `?token=` or `?error=` before the hash; the
  dashboard reads them from both places.
- **Code splitting.** The entry bundle contains only the landing page, the
  branding loader and a plain `fetch` that asks whether there is a session.
  The API and auth clients, the data providers (TanStack Query), each
  dashboard page, each docs page and the sign-in pages are separate chunks
  loaded with dynamic `import()` when first needed
  (`apps/dashboard/src/main.tsx`, `dashboard-app.tsx`).
- **Branding at runtime.** The app writes `/branding/branding.json` and
  `GET /api/branding` into CSS variables, the title and the favicon. The last
  result is kept in `localStorage`, so a return visit paints without waiting.
  See [branding](branding.md).
- **API outages.** No connection, a timeout, or a 5xx without the API's JSON
  becomes an `ApiUnreachableError` (`src/api-error.ts`). It never signs anyone
  out. At start the app shows a page that says so and tries again every 10
  seconds; in the dashboard a banner does the same and refetches once `/live`
  answers.
- **API address.** `VITE_API_BASE_URL`, fixed at build time; `same-origin`
  uses the page's own origin ([configuration](configuration.md#dashboard-build)).
- **Sessions.** Normally a Better Auth cookie (`credentials: "include"`). A
  user can also sign in with an API key or the service key, which is kept in
  `sessionStorage` and sent as a bearer token. The selected tenant slug is
  kept in `sessionStorage` and sent as `x-tenant-id`.
- **Docs.** `apps/dashboard/src/docs-page.tsx` bundles Markdown files from
  `docs/` at build time, one chunk each, and renders them with `marked`. Links to other
  docs in that set stay in the app; links to other repository files go to
  `{footer.sourceUrl}/blob/main/<path>`.

## Logging

All processes log JSON lines through pino (`apps/api/src/libs/logger.ts`)
with `service`, `env`, `level`, `time`, `msg`, and the current context:
`requestId`, `method`, `path`, `tenantId`, `userId`, `apiKeyId`, `queue`,
`jobId`, `runId`. Credential fields are redacted. See
[configuration](configuration.md#logging).
