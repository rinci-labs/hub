# Self-hosting Rinci Hub

Run the whole hub (dashboard, API, worker, Postgres, Valkey) on one machine with
Docker Compose. The files involved are `compose.yaml`, `compose.tls.yaml`,
`.env.selfhost.example` and `deploy/Caddyfile`. For Kubernetes, see
[Kubernetes](#kubernetes) at the end.

Facts this guide could not confirm from the repository are marked
`[unverified: ...]`.

## What you get

`docker compose up` starts these services (`compose.yaml`):

| Service | Image | What it does |
| --- | --- | --- |
| `postgres` | `postgres:17-alpine` | Database `hub`, user `hub`, data in the `postgres-data` volume. |
| `valkey` | `valkey/valkey:8-alpine` | Queues, schedules and rate-limit counters, with append-only persistence in the `valkey-data` volume. [Valkey](https://valkey.io) is the open source fork of Redis and speaks the same protocol. |
| `migrate` | `rinci-hub-api` (built from `apps/api/Dockerfile`) | One-shot: applies database migrations and converts legacy queue schedules, then exits. `api` and `worker` start only after it succeeds. |
| `api` | `rinci-hub-api` | The HTTP API on port 3000 inside the network. Health-checked on `/live`. |
| `worker` | `rinci-hub-api` | Background jobs: email delivery, scheduled tasks, workflow runs. |
| `web` | `rinci-hub-web` (built from `apps/dashboard/Dockerfile`) | Caddy. Serves the dashboard at `/` and proxies `/api/*`, `/health`, `/live`, `/openapi` and `/openapi/*` to the API. Starts after `api` is healthy. |
| `mailpit` | `axllent/mailpit` | Optional (`--profile mail-test`): catches every email the hub sends; inbox at http://localhost:8025. |

Only `web` (and `mailpit`, when enabled) publish ports on the host. Postgres
and Valkey are reachable only inside the Compose network.

**Single origin.** One address, `PUBLIC_URL`, serves both the dashboard and
the API: the dashboard image is built with `VITE_API_BASE_URL=same-origin`, so
it calls the API on its own origin through Caddy. Compose derives the
sign-in settings from `PUBLIC_URL`, so there is no CORS or cookie-domain
setup (`AUTH_COOKIE_DOMAIN` is only for split dashboard/API domains).

## Requirements

- Docker with Compose v2 (`docker compose`, not `docker-compose`).
- About 1 GB of free RAM for the containers [unverified: estimate; not
  measured. The Kubernetes manifests cap the API and the worker at 512 MiB
  each].
- An SMTP server the hub can send through (verification, password reset and
  invitation emails need it). To try the hub out, use the Mailpit profile
  instead.
- For public HTTPS: a domain whose DNS you control, and ports 80 and 443
  reachable on the host.
- `git` and `openssl` (to fetch the code and generate secrets).

## Quick start (local)

```bash
git clone <repository url> hub && cd hub
cp .env.selfhost.example .env
```

Generate four secrets and put them in `.env`:

```bash
openssl rand -hex 32   # POSTGRES_PASSWORD
openssl rand -hex 32   # SERVICE_KEY
openssl rand -hex 32   # BETTER_AUTH_SECRET
openssl rand -hex 32   # TENANT_SECRET_KEY
```

Set your SMTP server (`SMTP_HOST`, `SMTP_PORT`, `SMTP_DEFAULT_USER`,
`SMTP_DEFAULT_PASS`, optionally `SMTP_DEFAULT_FROM`). The hub only uses the
platform SMTP account when `SMTP_DEFAULT_PASS` is set.

Or, to catch all mail locally with Mailpit:

```bash
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_DEFAULT_USER=hub@example.com
SMTP_DEFAULT_FROM=hub@example.com
SMTP_DEFAULT_PASS=anything
```

Mailpit accepts any address and password, but the hub needs a full sender
address with a dotted domain: `hello@localhost` is rejected. On port 1025 the
hub does not require STARTTLS (it does on 587, and uses TLS on 465).

Start the stack:

```bash
docker compose up -d --build
# with Mailpit:
docker compose --profile mail-test up -d --build
```

The first build takes a few minutes. Then:

1. Open http://localhost:8080 and sign up with email and password (at least
   10 characters).
2. Open the verification link from the email (Mailpit: http://localhost:8025).
3. Make yourself platform admin:

   ```bash
   docker compose run --rm api bun run src/db/promote-admin.ts you@example.com
   ```

4. Sign in again (or reload) to see the admin pages.

**Platform admin** is a global role (`users.role = 'admin'`): it can act on
every tenant and change platform settings such as platform providers,
tenant status, quotas and whether a tenant may use the platform's email and
AI providers. The script also makes you `owner` of the **default tenant**
(`00000000-0000-4000-8000-000000000001`, slug `default`). The default tenant
is the trusted, in-house one: it uses the platform providers from `.env`, may
send from any address, may use ad-hoc SMTP, and may call private-network
URLs. Every other tenant is isolated (see
[multi-tenancy.md](multi-tenancy.md)).

## Public deployment with HTTPS

Caddy obtains and renews the certificate itself.

1. Create a DNS `A` (and/or `AAAA`) record for `hub.example.com` pointing at
   the host. Open ports 80 and 443.
2. In `.env`:

   ```bash
   SITE_ADDRESS=hub.example.com
   PUBLIC_URL=https://hub.example.com
   ```

3. Start with the TLS override, which publishes ports 80, 443 and 443/udp:

   ```bash
   docker compose -f compose.yaml -f compose.tls.yaml up -d --build
   ```

Every later `docker compose` command needs the same `-f` pair. Alternatively
put `COMPOSE_FILE=compose.yaml:compose.tls.yaml` in `.env` (use `;` as the
separator on Windows) [unverified: tested with this stack].

Certificates and Caddy state live in the `caddy-data` volume; keep it, or
Caddy requests new certificates on the next start.

### Behind an existing reverse proxy

If nginx, Traefik or another proxy already terminates TLS on the host:

- Keep `SITE_ADDRESS=:8080` and run plain `docker compose up -d --build`
  (no `compose.tls.yaml`).
- Proxy `https://hub.example.com` to `http://<host>:${HTTP_PORT}` (default
  8080). If the proxy runs on the same host, bind the published port to
  loopback yourself or firewall it, since Compose publishes it on all
  interfaces.
- Set `PUBLIC_URL=https://hub.example.com` (the external URL, not the
  internal one).
- Forward `Host` and the `X-Forwarded-For`/`X-Forwarded-Proto` headers.
  [unverified: Caddy does not trust incoming `X-Forwarded-*` headers unless
  `trusted_proxies` is configured, which `deploy/Caddyfile` does not do, so
  client IPs recorded by the API will be your proxy's address.]

## Configuration reference

All settings live in `.env`, which Compose reads for interpolation and also
passes to the `migrate`, `api` and `worker` containers. An empty value counts
as unset, so the application default applies. Less common settings
(`DATABASE_POOL_SIZE`, `LOG_TO_DATABASE`, `EMAIL_RATE_LIMIT_PER_SECOND`,
`ANTHROPIC_BASE_URL`, `GEMINI_BASE_URL`, `AI_PROVIDER_ORDER`,
`AI_REQUEST_TIMEOUT_MS`, `WORKFLOW_CONCURRENCY`, `WORKFLOW_MAX_RUN_MS`,
`ZOHO_SMTP_HOST`/`PORT`, `RESEND_ENDPOINT`, `SMTP_RYU_*`) are defined with
their defaults in `apps/api/src/config/env.shared.ts`; add them to `.env` to
change them.

### Set by Compose

These come from `compose.yaml` and override anything in `.env`:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` (secure cookies, `BETTER_AUTH_SECRET` required) |
| `DATABASE_URL` | `postgres://hub:${POSTGRES_PASSWORD}@postgres:5432/hub` |
| `REDIS_URL` | `redis://valkey:6379` (the variable keeps its name; Valkey uses the Redis protocol and URL scheme) |
| `BETTER_AUTH_URL` | `${PUBLIC_URL}` (OAuth callbacks are built from it) |
| `DASHBOARD_URL` | `${PUBLIC_URL}` (links in verification, reset and invitation emails) |
| `AUTH_TRUSTED_ORIGINS` | `${PUBLIC_URL}` |
| `PORT` | `3000` (set in the API image) |

### Required

Compose refuses to start when `PUBLIC_URL`, `POSTGRES_PASSWORD`, `SMTP_HOST`
or `SMTP_DEFAULT_USER` is empty. The secrets below it are checked by the
application instead.

| Variable | Example default | Notes |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:8080` | Where people open the hub. Must match the browser's address exactly (scheme, host, port). |
| `POSTGRES_PASSWORD` | (empty) | Password of the `hub` database user. Used when the database volume is first created; changing it later does not change the existing user's password. |
| `SERVICE_KEY` | (empty) | Full-access API bearer token (16+ characters). The API and worker fail to start without it. |
| `BETTER_AUTH_SECRET` | (empty) | Signs sessions and tokens (32+ characters, required with `NODE_ENV=production`). Changing it signs everyone out. |
| `TENANT_SECRET_KEY` | (empty) | Encrypts tenant provider credentials at rest (32+ characters). Without it tenants cannot add providers. Changing it makes stored provider credentials unreadable. |

### Web / TLS

| Variable | Example default | Notes |
| --- | --- | --- |
| `SITE_ADDRESS` | `:8080` | Caddy site address. `:8080` serves plain HTTP; a domain (`hub.example.com`) enables automatic HTTPS and needs `compose.tls.yaml`. |
| `HTTP_PORT` | `8080` | Host port mapped to Caddy's port 8080. |
| `HUB_VERSION` | `local` | Tag for the locally built `rinci-hub-api` and `rinci-hub-web` images (not in the example file). |

### Email

| Variable | Example default | App default if empty | Notes |
| --- | --- | --- | --- |
| `SMTP_HOST` | (empty, required) | | Your SMTP server, or `mailpit`. |
| `SMTP_PORT` | `587` | `587` | 587 requires STARTTLS, 465 uses TLS, other ports neither. |
| `SMTP_DEFAULT_USER` | (empty, required) | | SMTP login, usually an email address. |
| `SMTP_DEFAULT_PASS` | (empty) | | Without it the platform SMTP account is not configured. |
| `SMTP_DEFAULT_FROM` | (empty) | `SMTP_DEFAULT_USER` | Default sender: an address, `Name <address>`, or a display name. The resulting address needs a dotted domain (`hub@example.com`, not `hello@localhost`). |
| `EMAIL_PROVIDER_ORDER` | `smtp` | `smtp,zoho,resend` | Platform providers in fallback order (`smtp`, `zoho`, `resend`). Seeds the routing stored in Valkey; platform admins change it at runtime with `PUT /api/emails/providers`. |
| `RESEND_API_KEY` | (empty) | | Enables the Resend fallback. |
| `RESEND_DEFAULT_FROM` | (empty) | `noreply@send.rin.ci` | Set this if you enable Resend. |
| `ZOHO_SMTP_USER`, `ZOHO_SMTP_PASS`, `ZOHO_SMTP_FROM` | (empty) | | Zoho SMTP fallback (`smtp.zoho.com:465` unless `ZOHO_SMTP_HOST`/`ZOHO_SMTP_PORT` are set). |

These platform providers are used by the default tenant, and by other
tenants only if a platform admin allows it (`allowPlatformProviders`).

### Sign-in

| Variable | Example default | Notes |
| --- | --- | --- |
| `AUTH_DISABLE_SIGNUP` | `false` | `true` turns off email + password self sign-up. Invitations and social sign-in still work. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | (empty) | Google sign-in, enabled when both are set. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | (empty) | GitHub sign-in, enabled when both are set. |
| `AUTH_SYSTEM_EMAIL` | `service@hub.local` | User the service key acts as (app default `service@rinci.local`). |

Better Auth is mounted at `/api/identity`. Only identity routes are exposed
there: sign-up, sign-in (email, social), sign-out, OAuth callbacks, sessions,
email verification, password reset and change, account linking, and
accepting or declining invitations (`apps/api/src/libs/auth.ts`). Email
sign-up always requires email verification.

**Google:** in Google Cloud Console, create an OAuth client ID of type "Web
application". Authorized JavaScript origin: `{PUBLIC_URL}`. Authorized
redirect URI:

```text
{PUBLIC_URL}/api/identity/callback/google
```

**GitHub:** under Settings, Developer settings, OAuth Apps, create an app with
homepage URL `{PUBLIC_URL}` and authorization callback URL:

```text
{PUBLIC_URL}/api/identity/callback/github
```

The hub needs the account's email address; Better Auth requests the
`read:user` and `user:email` scopes for GitHub, so no extra configuration is
needed.

Accounts with the same email link automatically across email, Google and
GitHub sign-in.

### AI gateway (optional)

| Variable | Example default | Notes |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | (empty) | Platform Anthropic provider. |
| `OPENAI_API_KEY` | (empty) | Platform OpenAI-compatible provider. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Any OpenAI-compatible server: OpenRouter, Groq, vLLM, or a local Ollama (`http://ollama:11434/v1`). |
| `GEMINI_API_KEY` | (empty) | Platform Gemini provider. |
| `AI_DEFAULT_MODEL` | (empty) | Model used when a request names none, e.g. `anthropic/claude-sonnet-5-5`. |

Platform AI providers serve the default tenant, and other tenants only when a
platform admin sets `allowPlatformAi`. Tenants can add their own keys. See
[ai-hub.md](ai-hub.md).

### Limits and logs

| Variable | Default | Notes |
| --- | --- | --- |
| `TENANT_DEFAULT_REQUESTS_PER_MINUTE` | `600` | Per tenant, unless the tenant has its own setting. |
| `TENANT_DEFAULT_EMAILS_PER_MINUTE` | `120` | Emails accepted per tenant per minute. |
| `TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE` | `60` | AI calls per tenant per minute. |
| `TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE` | `120` | Service gateway calls per tenant per minute. |
| `SERVICE_REQUEST_TIMEOUT_MS` | `120000` | Time limit for one call to an outside service. |
| `SERVICE_MAX_BODY_BYTES` | `10485760` | Largest request body the service gateway accepts. |
| `TENANT_DEFAULT_AI_TOKENS_PER_DAY` | `1000000` | Input + output tokens per rolling 24 hours; `0` disables the cap. |
| `TENANT_MAX_OWNED_PER_USER` | `5` | Tenants a non-admin user may own. |
| `LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`. |

## Branding

Change the name, logo, colours and landing copy without rebuilding. Put a
`branding.json` (and any image files) in the `branding/` folder next to
`compose.yaml`; the `web` service serves that folder at `/branding/` and the
dashboard reads it on every page load.

```bash
cp branding/branding.example.json branding/branding.json
# edit it, add branding/logo.svg and branding/mark.svg, then reload the page
```

Every field is optional. Anything missing or invalid keeps the default, and a
missing file means the stock look.

| Field | What it changes |
| --- | --- |
| `name` | Product name: tab titles, sidebar, sign-in page, test emails. |
| `tagline` | The short line under the name in the sidebar. |
| `logoUrl` | Wide logo on the sign-in page (a path under `/branding/` or an `https://` URL). |
| `markUrl` | Square mark in the header and sidebar, also used as the browser tab icon. Without one, a renamed install shows the name's first letter. |
| `colors` | `ink` (page background), `ink2` (raised background), `paper` (text), `dim` and `faint` (secondary text), `line` (borders), `signal` (accent). Hex, `rgb()`, `hsl()` or `oklch()`. |
| `scheme` | `dark` or `light`. Set `light` when `ink` is a light colour, so form controls and scrollbars match. |
| `corners` | `sharp`, `soft` (default) or `round`. |
| `asciiArt` | `false` hides the animated ASCII mark behind the hero and sign-in page. |
| `landing.enabled` | `false` skips the landing page: signed-out visitors go straight to sign-in. |
| `landing.headline`, `landing.headlineAccent`, `landing.subtext` | The hero text. The accent is the end of the headline, drawn in the accent colour. |
| `footer.label`, `footer.url`, `footer.sourceUrl` | The footer's left link and its "Source" link. `null` hides either. |

Keep text readable when you pick colours: `paper` and `dim` on `ink` should
have a contrast ratio of at least 4.5:1.

Two things are set elsewhere:

- `APP_NAME` in `.env` is the name used in emails the hub sends (verification,
  password reset, invitations) and in the API reference. Restart `api` and
  `worker` after changing it.
- The page title and description that search engines and link previews read
  come from `apps/dashboard/index.html` and are fixed when the image is built.
  Edit that file and rebuild (`docker compose up -d --build web`) to change
  them.

The docs pages (`/#/docs`) are built from the repository's `docs/` folder, so
editing those files and rebuilding `web` changes what your install shows.

## First steps after install

Everything below can be done on the dashboard (tenant switcher in the header,
**Tenant**, **AI gateway** and **Users** pages) or with the API. The API
examples use the service key, which acts on the `default` tenant unless
`x-tenant-id` names another one. Run them from a trusted machine.

```bash
HUB=http://localhost:8080          # your PUBLIC_URL
SERVICE_KEY=...                    # from .env
```

**Create a tenant** (the caller becomes owner):

```bash
curl -X POST $HUB/api/tenants -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" -d '{"name":"Acme","slug":"acme"}'
```

**Add a sender domain.** Tenants other than `default` can only send from
domains they verified. The response contains the record to publish:

```text
_rinci-hub.acme.com  TXT  "rinci-hub-verify=<token>"
```

```bash
curl -X POST $HUB/api/tenants/current/domains -H "Authorization: Bearer $SERVICE_KEY" \
  -H "x-tenant-id: acme" -H "Content-Type: application/json" -d '{"domain":"acme.com"}'
# after DNS propagates:
curl -X POST $HUB/api/tenants/current/domains/<domainId>/verify \
  -H "Authorization: Bearer $SERVICE_KEY" -H "x-tenant-id: acme"
```

**Add providers.** A tenant's own email providers go under
`/api/tenants/current/email-providers` (example in
[multi-tenancy.md](multi-tenancy.md#setting-up-a-tenant)); its AI providers
under `/api/ai/providers` ([ai-hub.md](ai-hub.md#providers-per-tenant)).
Provider secrets are encrypted with `TENANT_SECRET_KEY`. Alternatively, a
platform admin can let the tenant use the platform providers.

**Create an API key.** Machine clients should use a `hub_...` key, not the
service key. A signed-in user creates one for the current tenant on the
dashboard or with `POST /api/auth/api-keys` (`{"name": "...", "scopes":
[...]}`). A tenant admin can add a user and issue a key in one step:

```bash
curl -X POST $HUB/api/auth/register -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"app@example.com","scopes":["emails:send"]}'
```

The response's `token` is shown only once. Scopes: `*`, `user`,
`emails:send`, `tasks:enqueue`, `ai:invoke`, `workflows:run`.

**Send a first email.** `POST /api/emails` takes a Resend-compatible body
(`to`, `subject`, and `text` or `html`; optional `from`, `reply_to`, `tags`):

```bash
curl -X POST $HUB/api/emails \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: first-email-1" \
  -d '{"to":"you@example.com","subject":"Hello","text":"Sent from my hub."}'
# {"id":"email_...","queued":true}
```

The email is queued and delivered by the worker; follow it on the dashboard's
email history or in `docker compose logs -f worker`. `POST /api/emails/send`
takes the older `{to, subject, body}` shape ([integration.md](integration.md)).

**Invite teammates.** On the **Tenant** page, or with
`POST /api/tenants/current/invitations` `{"email": "...", "role": "member"}`
from a signed-in dashboard session (API keys and the service key get `403`).
The email links to `{PUBLIC_URL}/#/invite/<id>` and expires after 7 days.

## Operations

### Upgrades

```bash
git pull
docker compose up -d --build     # add the -f pair if you use compose.tls.yaml
```

The `migrate` service runs first: it applies pending migrations (guarded by a
Postgres advisory lock) and converts legacy BullMQ repeatable task jobs to job
schedulers. `api` and `worker` start only if it exits successfully. Read the
release notes before upgrading, and back up first.

### Backups

Back up the database:

```bash
docker compose exec -T postgres pg_dump -U hub hub > backup.sql
```

Restore into an empty database (for example after `docker compose down -v`
and `docker compose up -d postgres`), with `api` and `worker` stopped:

```bash
docker compose exec -T postgres psql -U hub hub < backup.sql
docker compose up -d --build
```

Also keep a copy of `.env`, especially `TENANT_SECRET_KEY` and
`BETTER_AUTH_SECRET`. Losing `TENANT_SECRET_KEY` makes every stored tenant
provider credential unreadable; a different `BETTER_AUTH_SECRET` signs
everyone out. Valkey (`valkey-data` volume) holds queued jobs, job schedulers
and the runtime email provider routing; a database backup alone does not
include them.

### Logs

```bash
docker compose logs -f api worker
docker compose logs migrate
```

Logs are JSON lines on stdout. Request lines carry `requestId`, and after
authentication `tenantId` and `userId`; worker lines carry `queue` and
`jobId`. Error responses include the `requestId` to search for. Credentials
are redacted. 5xx errors and permanently failed jobs are also stored and shown
on the dashboard's **Logs** page. Details: [multi-tenancy.md](multi-tenancy.md#logging).

### Health checks

```bash
curl $HUB/live      # process is up: {"name":"@rinci/hub","status":"healthy"}
curl $HUB/health    # also pings Postgres and Valkey; 503 when unhealthy
docker compose ps   # health of each container
```

The OpenAPI reference is at `{PUBLIC_URL}/openapi` and the spec at
`{PUBLIC_URL}/openapi/json` (`@elysiajs/openapi` defaults).

### Scaling

Run more workers to process queues in parallel:

```bash
docker compose up -d --scale worker=3
```

Each worker process runs up to `WORKFLOW_CONCURRENCY` (default 5) workflow
runs at once. The `api` service can be scaled the same way, but Caddy's
`reverse_proxy api:3000` balancing across replicas is [unverified: depends
on Docker DNS returning all replica addresses].

### Resources

Postgres and Valkey use their image defaults; the hub sets no memory limits in
Compose. The Kubernetes manifests request 64 MiB and cap the API and worker at
512 MiB each, which is a reasonable starting point to size a host. Valkey
memory grows with queued jobs and retained job history.

## Security checklist

- Use strong, unique values for `POSTGRES_PASSWORD`, `SERVICE_KEY`,
  `BETTER_AUTH_SECRET` and `TENANT_SECRET_KEY` (`openssl rand -hex 32`), and
  keep `.env` out of version control.
- Serve the hub over HTTPS anywhere other than localhost.
- For a private install, set `AUTH_DISABLE_SIGNUP=true` after creating your
  admin account. Invitations still work.
- `SERVICE_KEY` has full access to every tenant. Use it only from servers and
  scripts; never put it in a browser or a client app. Give applications
  scoped `hub_...` API keys.
- Tenants other than `default` cannot reach private, loopback, link-local or
  cluster addresses from task webhooks, workflow `http` steps, AI provider
  base URLs or email provider hosts. Only give trusted users access to the
  `default` tenant, which is not restricted.
- Keep Postgres and Valkey unexposed. Compose does not publish their ports; do
  not add `ports:` for them.
- Rotate API keys (renew or revoke on the dashboard, or
  `POST /api/auth/api-keys/:id/renew`, `DELETE /api/auth/api-keys/:id`), and
  revoke keys of people who leave.
- Keep the host, Docker, and the hub up to date.

## Troubleshooting

**`required variable ... is missing a value: set ... in .env`**: Compose
refuses to start until `PUBLIC_URL`, `POSTGRES_PASSWORD`, `SERVICE_KEY`,
`BETTER_AUTH_SECRET`, `TENANT_SECRET_KEY`, `SMTP_HOST`, `SMTP_DEFAULT_USER` and
`SMTP_DEFAULT_PASS` are set in `.env`. If `api` or `worker` keeps restarting
instead, check `docker compose logs api` (for example
`SERVICE_KEY must be at least 16 characters`).

**Verification email does not arrive**: check `SMTP_HOST`, `SMTP_PORT`,
`SMTP_DEFAULT_USER` and that `SMTP_DEFAULT_PASS` is set, then
`docker compose logs -f worker`. With the Mailpit profile, look at
http://localhost:8025. Port 587 requires STARTTLS from the server.

**Worker log `Sender email address is required`**: `SMTP_DEFAULT_FROM` (or,
when it is empty, `SMTP_DEFAULT_USER`) is not a full email address with a
dotted domain. Use something like `hub@example.com`, not `hello@localhost`.

**Sign-in does not stick, or "invalid origin"**: `PUBLIC_URL` must match the
URL in the browser exactly (`http://localhost:8080` and
`http://127.0.0.1:8080` are different origins). Compose sets
`NODE_ENV=production`, which makes Better Auth issue `Secure` cookies; browsers
only keep those over HTTPS or on `localhost`. So plain HTTP works on
`http://localhost:8080` but not on `http://192.168.1.10:8080`: use HTTPS for
anything that is not localhost.

**OAuth `redirect_uri_mismatch`**: the callback URL registered with
Google/GitHub must be exactly `{PUBLIC_URL}/api/identity/callback/google` or
`.../github`, with the same scheme, host and port as `PUBLIC_URL`.

**502 from Caddy**: the API is not up yet or has crashed. Run
`docker compose ps` and `docker compose logs api`. `web` waits for `api` to be
healthy at startup, but returns 502 if the API restarts later.

**`migrate` failed** (`api` and `worker` do not start): run
`docker compose logs migrate`. Fix the cause (often a database password
mismatch with an existing `postgres-data` volume), then
`docker compose up -d` again.

**Certificate not issued**: DNS must point at the host and ports 80/443 must
be reachable from the internet; see `docker compose logs web`.

## Kubernetes

The manifests in `infra/kubernetes/hub` (applied with Kustomize) run the API
(`api`, 2 replicas) and worker (`api-worker`) Deployments from the
`ghcr.io/rinci-labs/hub-api` image, each with a `migrate` init container
(`bun run src/db/migrate.ts`) that applies migrations before the new version
starts, plus the route, network policy and CI RBAC. Configuration comes from
the `api-config` ConfigMap (`api-configmap.yaml`) and the `api-secret` Secret
(`api-secret.example.yaml` shows the keys and a `kubectl create secret`
command); Postgres and Valkey are expected to exist already. These manifests
do not include the dashboard: when it is served from another subdomain, set
`BETTER_AUTH_URL`, `DASHBOARD_URL`, `AUTH_TRUSTED_ORIGINS` and
`AUTH_COOKIE_DOMAIN` as described in
[multi-tenancy.md](multi-tenancy.md#sign-in-better-auth).
