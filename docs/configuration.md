# Configuration reference

Every setting Rinci Hub reads, in one place. The source of truth is
`apps/api/src/config/env.shared.ts` (the API and worker schema),
`apps/api/src/libs/logger.ts`, `apps/dashboard/src/config.ts`,
`compose.yaml` and `apps/redis-gateway/src/config.ts`. If this page and the
code disagree, the code wins.

Related pages: [self-hosting](self-hosting.md), [branding](branding.md),
[architecture](architecture.md),
[Cloudflare Pages and Coolify](deployment-coolify.md),
[Kubernetes deployment](deployment-kubernetes.md).

## How settings are read

- **Environment variables.** The API, worker and migrate processes read
  `process.env`. Values are validated with Zod the first time any setting is
  used, which is at startup. An invalid value stops the process with a
  validation error that names the variable.
- **`.env` files.** In local development the API loads `.env.local`, then
  `.env`, from the current working directory (`apps/api` when you use the
  root scripts). A variable that is already set in the environment is never
  overwritten by a file.
- **Empty means unset.** An empty string counts as "not set", so the default
  applies. This matters for `.env.selfhost.example`, which lists many keys
  with empty values.
- **Booleans** accept `true`, `1`, `yes`, `on` and `false`, `0`, `no`,
  `off` (any case). Anything else is a validation error.
- **Lists** (`AUTH_TRUSTED_ORIGINS`, `EMAIL_PROVIDER_ORDER`,
  `AI_PROVIDER_ORDER`) are comma separated. Spaces around items are ignored
  and duplicates are dropped.
- **Docker Compose** reads `.env` twice: to fill `${...}` placeholders in
  `compose.yaml`, and as `env_file` for the `migrate`, `api` and `worker`
  containers. Values set under `environment:` in `compose.yaml` win over
  `.env` (see [Compose variables](#compose-variables)).
- **Kubernetes** passes the `api-config` ConfigMap and then the `api-secret`
  Secret with `envFrom`. See [Kubernetes deployment](deployment-kubernetes.md).

### Which process reads what

| Name | What it is |
| --- | --- |
| `api` | The HTTP server, `apps/api/src/index.ts`. |
| `worker` | The queue consumer, `apps/api/src/infra/worker.ts`. |
| `migrate` | The one-shot migration job, `apps/api/src/db/migrate.ts`. It reads `DATABASE_URL` directly. When `REDIS_URL` is set it also loads the full schema (to convert legacy queue schedules), so it needs a valid `SERVICE_KEY` too. |
| `web` | Caddy serving the dashboard (`deploy/Caddyfile`). |
| build | The dashboard build (`vite build`). Values are baked into the static files. |

The API and the worker import the same modules, so in practice give both
the same environment. The "Read by" column says which process acts on the
value.

## Core

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development`, `test`, `production` | `production` turns on `Secure` session cookies, makes `BETTER_AUTH_SECRET` mandatory, and switches the default log level to `info` with JSON output. Compose and the Kubernetes ConfigMap set `production`. | all |
| `PORT` | No | `3000` | 1 to 65535 | Port the API listens on. The API image also sets `PORT=3000`. | api |
| `SERVICE_KEY` | **Yes** | none | 16 characters or more | Bearer token with full access to every tenant. It acts as a platform admin (the system user `AUTH_SYSTEM_EMAIL`). Every process that loads the schema refuses to start without it. Generate with `openssl rand -hex 32`. | api (validated by api, worker, migrate) |
| `APP_NAME` | No | `Rinci Hub` | 1 to 60 characters | Product name in the emails the API sends (verification, password reset, invitations), in Better Auth's `appName`, and in the OpenAPI title. The dashboard name comes from [branding](branding.md). | api |

## Database

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `DATABASE_URL` | **Yes, in practice** | none | A `postgres://` URL | Postgres connection. The schema marks it optional, but without it sign-in fails (`Better Auth needs DATABASE_URL`), nothing is stored, and `migrate` exits with an error. Compose builds it from `POSTGRES_PASSWORD`. | api, worker, migrate |
| `DATABASE_POOL_SIZE` | No | `5` | 1 to 100 | Maximum Postgres connections per process. Each API replica and each worker has its own pool. | api, worker |

Fixed in code (`apps/api/src/db/client.ts`): statement timeout 30 s, idle
timeout 20 s, connect timeout 10 s. The migrate job uses one connection and
a Postgres advisory lock, so parallel runs wait for each other.

## Redis / Valkey

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `REDIS_URL` | No (but needed for queues) | `redis://localhost:6379` | `redis://` or `rediss://` (TLS) URL, with optional `:password@` | Queues (BullMQ), job schedulers, rate-limit counters and the runtime email routing. `rediss://` enables TLS with the host name as SNI and forces IPv4. | api, worker, migrate |

Any server that speaks the Redis protocol works. Compose uses Valkey 8; the
Kubernetes manifests use Dragonfly. Queue names are wrapped in braces
(`{email}`, `{task}`, `{workflow}`) so each queue stays in one Redis Cluster
hash slot.

If Redis is unreachable, rate limits fall back to a counter in each
process's memory, and queueing fails with an error. `/health` reports
`unhealthy` in that case.

## Sign-in and auth

Better Auth is mounted at `/api/identity`. See
[authentication](authentication.md#signing-in-people) for the flows.

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `BETTER_AUTH_URL` | No | `http://localhost:3000` | URL | Public URL of the API. OAuth callbacks are `{BETTER_AUTH_URL}/api/identity/callback/{provider}`. Compose sets it to `PUBLIC_URL`. | api |
| `BETTER_AUTH_SECRET` | **Yes in production** | none | 32 characters or more | Signs sessions and tokens. The API refuses sign-in requests in `production` without it. Changing it signs everyone out. | api |
| `DASHBOARD_URL` | No | `http://localhost:5173` | URL | Base of links in verification, password-reset and invitation emails (`{DASHBOARD_URL}/#/invite/<id>`). Compose sets it to `PUBLIC_URL`. | api |
| `AUTH_TRUSTED_ORIGINS` | No | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated origins | Origins allowed to call the auth routes with cookies. Also added to the CORS allow list. Compose sets it to `PUBLIC_URL`. | api |
| `AUTH_COOKIE_DOMAIN` | No | none | Domain, e.g. `example.com` | Shares the session cookie across subdomains. Only needed when the dashboard and API are on different subdomains. | api |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | No | none | Strings | Google sign-in. Available only when both are set. A platform admin can still switch it off in the sign-in settings. | api |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | No | none | Strings | GitHub sign-in. Available only when both are set. A platform admin can still switch it off in the sign-in settings. | api |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | No | none | Strings from Cloudflare | Cloudflare Turnstile. With both set, the Turnstile sign-in setting can be on, and it starts on. The site key is public: `GET /api/auth/config` returns it to the sign-in page. Keep the secret key private. When both are set they win over keys created by the Cloudflare wizard. See [authentication](authentication.md#cloudflare-turnstile). | api |
| `CLOUDFLARE_TUNNEL_TOKEN_FILE` | No | `/var/lib/hub/cloudflared/token` | File path | Where the Cloudflare setup wizard writes the tunnel token. The `cloudflared` container reads it. Compose mounts the `cloudflared-token` volume at `/var/lib/hub/cloudflared` in `api` and sets this path. See [Cloudflare setup](self-hosting.md#cloudflare-setup-optional). | api |
| `AUTH_FIRST_USER_ADMIN` | No | `true` | Boolean | On an install with no accounts yet, the first account becomes a platform admin and its email counts as verified. The system user of `SERVICE_KEY` does not count as an account. `false` leaves the first account a normal user; use `promote-admin.ts` then. | api |
| `AUTH_SYSTEM_EMAIL` | No | `service@rinci.local` | Email address | Email of the system user the `SERVICE_KEY` acts as. The user is created on first use with role `service`. | api |

### Sign-in defaults

These variables are only defaults. A platform admin can change each one in
the dashboard (Settings > Sign-in) or with `PUT /api/settings/auth`. After
the first save, the stored settings win over all of these variables. See
[sign-in settings](authentication.md#sign-in-settings) and
[runtime overrides](#sign-in-settings-store).

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `AUTH_EMAIL_PASSWORD` | No | `true` | Boolean | Sign-in with email and password. | api |
| `AUTH_DISABLE_SIGNUP` | No | `false` | Boolean | `true` closes self sign-up for every method: email and password, Google and GitHub. Invited people and the very first account can still create an account. | api |
| `AUTH_REQUIRE_EMAIL_VERIFICATION` | No | `true` | Boolean | New email and password accounts must confirm their address before they can sign in. | api |
| `AUTH_ALLOWED_EMAIL_DOMAINS` | No | empty (any domain) | Comma-separated domains, e.g. `acme.com,acme.dev` | Only addresses at these domains, or their subdomains, may create accounts. Applies to every method. Existing accounts are not affected. Values are lower-cased. | api |
| `AUTH_BLOCK_LEAKED_PASSWORDS` | No | `false` | Boolean | Refuse passwords found in known data breaches (HaveIBeenPwned). Only the first characters of a hash of the password leave the server. Needs outbound HTTPS to `api.pwnedpasswords.com`. | api |
| `AUTH_ALLOW_TWO_FACTOR` | No | `true` | Boolean | Users may turn on two-factor sign-in with an authenticator app. `false` stops new enrolments; people who already use it keep it. | api |
| `AUTH_KEY_SIGN_IN` | No | `false` | Boolean | `true` makes the dashboard sign-in page offer "Use an API key or service key". `false` hides that form. It does not turn keys off: they keep working against the API. | api |

There is no variable for the Turnstile setting. It starts on when both
Turnstile keys are set.

Fixed in code (`apps/api/src/libs/auth.ts`): minimum password length 10,
invitations expire after 7
days, the session cookie cache is 5 minutes, and accounts with the same
email link automatically across email, Google and GitHub.

CORS also always allows a built-in list of origins from the hosted service
(`apps/api/src/core/server.ts`): `http://localhost:5173` to `:5179`,
`http://127.0.0.1:5173` to `:5179`, `https://in.rin.ci`,
`https://hub.rin.ci` and `https://*.rinci-hub.pages.dev`. This list is not
configurable.

## Email providers (platform)

Platform providers are the ones configured here. The `default` tenant uses
them, and other tenants only when a platform admin sets
`allowPlatformProviders`. Tenants can also add their own providers in the
dashboard; those are stored encrypted in Postgres, not in env.

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `SMTP_HOST` | Yes for SMTP | `mail.rin.ci` | Host name | Platform SMTP server. The default points at the hosted service, so always set it. Compose requires it. | worker (api shows it) |
| `SMTP_PORT` | No | `587` | 1 to 65535 | `465` uses implicit TLS. `587` requires STARTTLS. Any other port (for example Mailpit's `1025`) requires neither. | worker |
| `SMTP_DEFAULT_USER` | Yes for SMTP | `hello@mail.rin.ci` | String | SMTP login of the main account (id `hello`). Also the envelope sender. Compose requires it. | worker |
| `SMTP_DEFAULT_PASS` | Yes for SMTP | none | String | Password of the main account. Without it the platform SMTP account does not exist and `smtp` shows as not configured. Compose requires it. | worker |
| `SMTP_DEFAULT_FROM` | No | `SMTP_DEFAULT_USER` | An address, `Name <address>`, or a display name | Default sender address of the main account. The address must have a dotted domain (`hub@example.com`, not `hello@localhost`). See [Sender names](#sender-names). | worker |
| `SMTP_RYU_PASS` | No | none | String | Password of an optional second account with id `ryu` (login `ryu`). Callers pick it with `"account": "ryu"` on `POST /api/emails/send`. | worker |
| `SMTP_RYU_FROM` | No | `ryu@{SMTP_HOST}` | Address or display name | Sender of the `ryu` account. A bare name becomes `"Name" <ryu@{SMTP_HOST}>`. | worker |
| `ZOHO_SMTP_HOST` | No | `smtp.zoho.com` | Host name | Zoho SMTP server. | worker |
| `ZOHO_SMTP_PORT` | No | `465` | 1 to 65535 | Zoho SMTP port. | worker |
| `ZOHO_SMTP_USER`, `ZOHO_SMTP_PASS` | No | none | Strings | Zoho login. Zoho counts as configured only when both are set. | worker |
| `ZOHO_SMTP_FROM` | No | `ZOHO_SMTP_USER` | Address | Sender for every Zoho email. The request's `from` address is not used with Zoho. | worker |
| `RESEND_API_KEY` | No | none | String | Enables the Resend HTTP provider. | worker |
| `RESEND_DEFAULT_FROM` | No | `noreply@send.rin.ci` | Address | Sender for every platform Resend email. It always wins over the request's `from` address. The default is the hosted service's domain, so set your own verified address if you enable Resend. | worker |
| `RESEND_ENDPOINT` | No | `https://api.resend.com/emails` | URL | Resend API endpoint. Also the default for tenant Resend providers. | worker |
| `EMAIL_PROVIDER_ORDER` | No | `smtp,zoho,resend` | Non-empty list of `smtp`, `zoho`, `resend` | Order the platform providers are tried in. Seeds the routing stored in Valkey (see [Runtime email routing](#runtime-email-routing)). | api, worker |
| `EMAIL_RATE_LIMIT_PER_SECOND` | No | `5` | 1 to 1000 | Email jobs processed per second, and the email worker's concurrency. | worker |

### Sender names

The worker builds the `From` header as `"<display name>" <address>`. The
address comes from the request's `from`, else the account's default. The
display name comes from the request's `from`, else the signed-in user's
name, else the fixed text `Rinci` (`apps/api/src/infra/processor.ts`). A
display name in `SMTP_DEFAULT_FROM` is not used. Emails the API sends on its
own (verification, password reset, invitations) have no user, so they show
`Rinci` as the sender name. See [branding](branding.md#fixed-in-code).

The SMTP envelope sender (`MAIL FROM`) is always the authenticated login, so
servers that only allow sending as the logged-in user accept the message.

## AI gateway (platform providers)

The `default` tenant uses these, and other tenants only when a platform
admin sets `allowPlatformAi`. Tenants can add their own provider keys. See
[AI gateway](ai-gateway.md).

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | No | none | String | Platform Anthropic provider. | api, worker |
| `ANTHROPIC_BASE_URL` | No | `https://api.anthropic.com` | URL | Anthropic API base. | api, worker |
| `OPENAI_API_KEY` | No | none | String | Platform OpenAI-compatible provider. | api, worker |
| `OPENAI_BASE_URL` | No | `https://api.openai.com/v1` | URL | Any OpenAI-compatible server: OpenAI, OpenRouter, Groq, vLLM, Ollama (`http://ollama:11434/v1`). | api, worker |
| `GEMINI_API_KEY` | No | none | String | Platform Gemini provider. | api, worker |
| `GEMINI_BASE_URL` | No | `https://generativelanguage.googleapis.com/v1beta` | URL | Gemini API base. | api, worker |
| `AI_PROVIDER_ORDER` | No | `anthropic,openai,gemini` | Non-empty list of `anthropic`, `openai`, `gemini` | Order platform providers are tried in. A provider missing from the list is never used, even if its key is set. | api, worker |
| `AI_DEFAULT_MODEL` | No | none | Model spec, e.g. `anthropic/claude-sonnet-5-5` | Model used when a request names none. Without it, such requests fail with "No model given and AI_DEFAULT_MODEL is not set". | api, worker |
| `AI_REQUEST_TIMEOUT_MS` | No | `120000` | 1000 to 600000 | Time limit for one call to an AI provider. | api, worker |

The worker reads the AI settings because workflow `llm` steps run there.

## Service gateway

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `SERVICE_REQUEST_TIMEOUT_MS` | No | `120000` | 1000 to 600000 | Time limit for one call to an outside service through `/api/services/...`. | api |
| `SERVICE_MAX_BODY_BYTES` | No | `10485760` (10 MiB) | 1024 to 104857600 | Largest request body the gateway accepts (`413` above it). The body is held in memory so it can be retried on another account. | api |

Account cool-downs after `429`, `401`, `402` or `403` answers are kept in
each API process's memory. See [services](services.md).

## Tenancy, quotas and limits

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `TENANT_SECRET_KEY` | Yes to use tenant providers | none | 32 characters or more | Key for the AES-256-GCM encryption of tenant email providers, AI providers and service accounts. Without it tenants cannot add providers. Changing it makes every stored secret unreadable (see [architecture](architecture.md#how-secrets-are-stored)). | api, worker |
| `TENANT_DEFAULT_REQUESTS_PER_MINUTE` | No | `600` | 1 or more | API requests per tenant per minute, when the tenant has no `requestsPerMinute`. | api |
| `TENANT_DEFAULT_EMAILS_PER_MINUTE` | No | `120` | 1 or more | Emails accepted per tenant per minute (`emailsPerMinute`). Counted when an email is queued. | api, worker |
| `TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE` | No | `60` | 1 or more | AI calls per tenant per minute (`aiRequestsPerMinute`), including workflow `llm` steps. | api, worker |
| `TENANT_DEFAULT_AI_TOKENS_PER_DAY` | No | `1000000` | 0 or more | Input + output tokens per tenant in a rolling 24 h window (`aiTokensPerDay`). `0` means no cap. | api, worker |
| `TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE` | No | `120` | 1 or more | Service gateway calls per tenant per minute (`serviceRequestsPerMinute`). | api |
| `TENANT_MAX_OWNED_PER_USER` | No | `5` | 0 or more | Tenants a user who is not a platform admin may own. | api |

Limits fixed in code:

| Limit | Value | Where |
| --- | --- | --- |
| Requests per client IP | 120 per minute | `apps/api/src/middleware/index.ts`. Only applied when the request carries `cf-connecting-ip` or `x-forwarded-for`. |
| Requests per API key or signed-in user | 120 per minute | `apps/api/src/middleware/auth-macro.ts` |
| Task queue concurrency | 5 jobs per worker | `apps/api/src/infra/worker.ts` |
| Task webhook timeout | 15 s, redirects not followed | `apps/api/src/infra/task-processor.ts` |

Rate-limit headers: `x-ratelimit-*` (IP), `x-auth-ratelimit-*` (key or
user) and `x-tenant-ratelimit-*` (tenant). A `429` carries `retry-after`.

## Workflows

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `WORKFLOW_CONCURRENCY` | No | `5` | 1 to 100 | Workflow runs processed in parallel by one worker process. | worker |
| `WORKFLOW_MAX_RUN_MS` | No | `900000` (15 min) | 1000 or more | Hard limit on one run's wall time, counted from its first start (resumes included). | worker |

Fixed in code (`apps/api/src/modules/workflows/`): up to 8 steps run at
once, a step output is capped at 512 KB, and an `http` step response at
1 MB.

## Logging

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `LOG_LEVEL` | No | `info` in production, `silent` in test, `debug` otherwise | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent` | Minimum level written to stdout. | all |
| `LOG_PRETTY` | No | pretty only for an interactive terminal outside production | `true` or anything else | `true` forces human-readable output; any other non-empty value forces JSON lines. Read directly by the logger, not by the schema. | all |
| `LOG_TO_DATABASE` | No | `true` | Boolean | Stores 5xx errors and permanently failed jobs in the `app_logs` table, shown on the dashboard's Logs page. Tenant audit entries (`tenant.created`, `tenant.updated`, ...) and "Failed to queue email" entries are stored either way. | api, worker |
| `SERVICE_NAME` | No | `hub-api` | String | Value of the `service` field on every log line. Not in the schema; read by the logger. | all |

Credentials are redacted from log lines (`password`, `pass`, `secret`,
`token`, `apiKey`, `authorization`, `cookie` keys). See
[architecture](architecture.md#logging) for the log fields.

## Dashboard build

The dashboard is a static site. Its settings are fixed when it is built.

| Variable | Required | Default | Allowed values | What it does | Read by |
| --- | --- | --- | --- | --- | --- |
| `VITE_API_BASE_URL` | No | Production build: `https://hub.rin.ci` (the hosted service). Dev server: `http://localhost:3000`. | `same-origin`, or a URL | Where the dashboard calls the API. `same-origin` means the page's own origin, which is what the self-host image uses (`apps/dashboard/Dockerfile` sets it as a build argument). | build |
| `VITE_LANDING` | No | unset (landing page on) | `off` | `off` hides the landing page unless `branding.json` sets `landing.enabled: true`. The self-host image is built with `off`. See [branding](branding.md#landing-page-default) [unverified: being added to `apps/dashboard/Dockerfile` and the dashboard code when this was written]. | build |

Vite reads them from the build environment or from `.env` files in
`apps/dashboard/`. If you build the dashboard yourself for another host, set
`VITE_API_BASE_URL`: an unset value in a production build points at the hosted service. The
`VITE_API_BASE_URL` line in `apps/api/.env.example`
has no effect: the API does not read it and Vite does not look in
`apps/api/`.

Name, logo, colours and landing text are not build settings. They come
from `branding.json` at runtime. See [branding](branding.md).

## Compose variables

These are read by `compose.yaml` and `deploy/Caddyfile`, not by the
application.

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `PUBLIC_URL` | **Yes** | none (example: `http://localhost:8080`) | The address people open. Compose copies it into `BETTER_AUTH_URL`, `DASHBOARD_URL` and `AUTH_TRUSTED_ORIGINS`. Must match the browser's address exactly (scheme, host, port). |
| `POSTGRES_PASSWORD` | **Yes** | none | Password of the `hub` database user, used to build `DATABASE_URL`. Postgres only applies it when the data volume is first created. |
| `SITE_ADDRESS` | No | `:8080` | Caddy site address. `:8080` serves plain HTTP. A domain (`hub.example.com`) makes Caddy obtain a TLS certificate; use it with `compose.tls.yaml`. |
| `HTTP_PORT` | No | `8080` | Host port mapped to Caddy's port 8080. |
| `HUB_VERSION` | No | `latest` | Tag of `ghcr.io/rinci-labs/hub-api` and `hub-web` to run: a release such as `1.2.3`, `latest`, `main` or `sha-<commit>`. Pin a release for predictable upgrades. |
| `COMPOSE_PROFILES` | No | none | Read by Docker Compose itself. `tunnel` starts `cloudflared`, `mail-test` starts Mailpit; separate several with commas. Same as passing `--profile`. |

Compose sets these for `migrate`, `api` and `worker`, overriding `.env`:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | `postgres://hub:${POSTGRES_PASSWORD}@postgres:5432/hub` |
| `REDIS_URL` | `redis://valkey:6379` |
| `BETTER_AUTH_URL`, `DASHBOARD_URL`, `AUTH_TRUSTED_ORIGINS` | `${PUBLIC_URL}` |
| `CLOUDFLARE_TUNNEL_TOKEN_FILE` | `/var/lib/hub/cloudflared/token` |

Compose refuses to start (`required variable ... is missing a value`) until
these are non-empty in `.env`: `PUBLIC_URL`, `POSTGRES_PASSWORD`,
`SERVICE_KEY`, `BETTER_AUTH_SECRET`, `TENANT_SECRET_KEY`, `SMTP_HOST`,
`SMTP_DEFAULT_USER` and `SMTP_DEFAULT_PASS`.

## Redis gateway (`apps/redis-gateway`)

A separate, small HTTP service that gives token-scoped access to one or more
Redis servers (`get`, `keys`, `set`, `mget`, `del`, `incr`, `expire`, with a
key prefix per account). It is not part of `compose.yaml` or the Kubernetes
manifests.

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | Listen port. |
| `CLUSTER_<ID>_URL` | Yes, at least one | none | Redis URL of a cluster. `<ID>` is upper-case letters and digits; it is used in lower case in paths (`/<id>/get`). |
| `ACCOUNT_<ID>_TOKEN` | Yes, at least one | none | Bearer token of an account. |
| `ACCOUNT_<ID>_CLUSTERS` | Yes, per account | none | Comma-separated cluster ids the account may use. |
| `ACCOUNT_<ID>_PREFIX` | No | the account id in lower case | Prefix added to every key (`<prefix>:<key>`). |

## Runtime overrides

Some env values are only defaults. Three stores can override them while the
hub runs.

### Tenant settings

Each tenant has a `settings` object in Postgres. A value set there shadows
the env default for that tenant. The dashboard's Tenant page shows the
current values; change them with `PATCH /api/tenants/current` and an
`x-tenant-id` header:

```bash
curl -X PATCH "$HUB/api/tenants/current" \
  -H "Authorization: Bearer $SERVICE_KEY" -H "x-tenant-id: acme" \
  -H "Content-Type: application/json" \
  -d '{"settings":{"emailsPerMinute":300,"allowPlatformProviders":true}}'
```

| Setting | Type and bounds | Shadows | `default` tenant when unset | New tenants start with | Who may change it |
| --- | --- | --- | --- | --- | --- |
| `requestsPerMinute` | integer, 1 to 100000 | `TENANT_DEFAULT_REQUESTS_PER_MINUTE` | env default | unset (env default) | platform admin |
| `emailsPerMinute` | integer, 1 to 100000 | `TENANT_DEFAULT_EMAILS_PER_MINUTE` | env default | unset | platform admin |
| `aiRequestsPerMinute` | integer, 1 to 100000 | `TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE` | env default | unset | platform admin |
| `aiTokensPerDay` | integer, 0 to 10000000000 (0 = no cap) | `TENANT_DEFAULT_AI_TOKENS_PER_DAY` | env default | unset | platform admin |
| `serviceRequestsPerMinute` | integer, 1 to 100000 | `TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE` | env default | unset | platform admin |
| `allowPlatformProviders` | boolean | platform email providers | `true` | `false` | platform admin |
| `allowPlatformAi` | boolean | platform AI providers | `true` | `false` | platform admin |
| `allowAdhocSmtp` | boolean | per-request SMTP credentials on `POST /api/emails/send` | `true` | `false` | platform admin |
| `enforceVerifiedDomains` | boolean | sender domain check | `false` | `true` | tenant admin or owner, and platform admins |

Things to know:

- A tenant admin who is not a platform admin gets `403` when the body sets
  any of the platform-admin settings. `status` (`active` or `suspended`) is
  also platform-admin only.
- Updates are merged into the stored object. There is no way to clear a
  value back to "use the env default" through the API (`null` is rejected).
  A tenant with its own number keeps it when you change the env default.
- `enforceVerifiedDomains` can be turned off by the tenant's own admins.
  Combined with `allowPlatformProviders`, that lets them send from any
  domain through your platform providers. Grant `allowPlatformProviders`
  only to tenants you trust.

### Runtime email routing

The platform email provider order and on/off switches are stored in Valkey
under the key `hub:email:providers:config`. `EMAIL_PROVIDER_ORDER` is only
the starting value. Once a platform admin saves routing (dashboard
Settings page, or `PUT /api/emails/providers`), the stored order wins and
later changes to `EMAIL_PROVIDER_ORDER` have no effect.

```bash
curl -X PUT "$HUB/api/emails/providers" \
  -H "Authorization: Bearer $SERVICE_KEY" -H "Content-Type: application/json" \
  -d '{"order":["smtp","resend"],"enabled":{"smtp":true,"zoho":false,"resend":true}}'
```

To go back to the env value, delete the key (for Compose:
`docker compose exec valkey valkey-cli del hub:email:providers:config`).
Without Redis, the env order is used and the `PUT` returns `503`.

### Sign-in settings store

The sign-in defaults (`AUTH_EMAIL_PASSWORD`, `AUTH_DISABLE_SIGNUP`,
`AUTH_REQUIRE_EMAIL_VERIFICATION`, `AUTH_ALLOWED_EMAIL_DOMAINS`,
`AUTH_BLOCK_LEAKED_PASSWORDS`, `AUTH_ALLOW_TWO_FACTOR`, `AUTH_KEY_SIGN_IN`, and the Google,
GitHub and Turnstile switches) are stored in Postgres, in the
`platform_settings` table under the key `auth`. Nothing is stored until a
platform admin saves a change, and then only the fields that admin changed
are stored. Every other setting keeps following its environment variable.
A setting an admin has changed no longer follows its variable until the row
is deleted.

Every API process reads the row at startup and again every 15 seconds. To go
back to the env values, delete the row:

```bash
docker compose exec postgres psql -U hub -d hub \
  -c "DELETE FROM platform_settings WHERE key = 'auth';"
```

Secrets (Google and GitHub client secrets, the Turnstile secret key) are
never stored there. They only come from the environment.
