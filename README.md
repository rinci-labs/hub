# @rinci/hub

A Bun/Elysia email relay and task API for the Rinci Hub cluster.

## Features

- **Bun API**: Elysia HTTP server running in Kubernetes.
- **Background Queues**: BullMQ workers backed by Valkey (or any Redis-protocol server, such as Dragonfly).
- **Persistence**: Postgres via Drizzle ORM.
- **Email Providers**: SMTP/Stalwart primary delivery with optional Zoho SMTP and Resend fallback.
- **AI gateway**: One API (`/api/ai/chat`, streaming too) in front of Anthropic, OpenAI-compatible servers (OpenRouter, Groq, vLLM, Ollama) and Gemini, with per-tenant keys, fallback across providers, quotas and token/cost metering. See [docs/ai-hub.md](docs/ai-hub.md).
- **Service gateway**: Call Firecrawl, Tavily, Exa, Serper, Brave, Jina or any HTTP API through `/api/services/<service>/...` with several accounts per service, failover on rate limits and spent credit, encrypted keys and usage metering. See [docs/services.md](docs/services.md).
- **Workflows**: DAGs of `llm`, `http`, `email` and `transform` steps with templated data passing, branching, retries and cron schedules, run on the queue.
- **Usage metering**: Emails, AI calls, tasks and workflow runs recorded per tenant (`/api/usage`).
- **Multi-tenant**: Organizations with members and roles, verified sender domains, and their own SMTP/Zoho/Resend providers. Every key, event and log belongs to one tenant. See [docs/multi-tenancy.md](docs/multi-tenancy.md).
- **Auth Hub**: Dashboard sign-in with [Better Auth](https://www.better-auth.com) (email + password, Google, GitHub), email invitations, generated per-user API keys bound to a tenant, and service-key auth.
- **Dashboard APIs**: Usage, auth events, application logs, and email event history, scoped per tenant.
- **Structured logs**: JSON logs tagged with request, tenant, user and job ids, with credentials redacted.

## Architecture

- `apps/api`: Bun API and BullMQ worker.
- `apps/dashboard`: Vite React dashboard.
- `packages/api-client`: Eden client and shared API response types.
- `infra/kubernetes/mail`: internal Postgres, Dragonfly, and Stalwart services.
- `infra/kubernetes/hub`: API, worker, routing, network policy, and CI deploy RBAC.

## Self-hosting

Run the dashboard, API, worker, Postgres and Valkey on one machine with
Docker Compose, behind Caddy on a single URL (automatic HTTPS optional):

```bash
cp .env.selfhost.example .env   # fill in PUBLIC_URL, secrets and SMTP
docker compose up -d --build    # http://localhost:8080
```

Setup, HTTPS, configuration reference, backups, upgrades and
troubleshooting: [docs/self-hosting.md](docs/self-hosting.md).

## Local Development

Install dependencies:

```bash
bun install
```

Copy the API environment file and fill secrets:

```bash
cp apps/api/.env.example apps/api/.env.local
```

Prepare Postgres:

```bash
bun run db:generate
bun run db:migrate
```

Start the API and BullMQ worker:

```bash
bun run dev
```

Start the dashboard:

```bash
bun run dev:dashboard
```

## Cluster Runtime

Hub uses internal Kubernetes DNS for service-to-service traffic:

```bash
REDIS_URL=redis://:<password>@dragonfly.mail.svc.cluster.local:6379
DATABASE_URL=postgres://hub:<password>@postgres.mail.svc.cluster.local:5432/hub
SMTP_HOST=stalwart.mail.svc.cluster.local
SMTP_PORT=587
```

The API image is published by GitHub Actions to:

```text
ghcr.io/rinci-labs/hub-api
```

The API and worker pods run a `migrate` init container
(`bun run src/db/migrate.ts`) that applies pending DB migrations and converts
legacy BullMQ repeatable cron tasks before the new version starts. The deploy
workflow updates its image together with the main containers.

## Email Providers

`EMAIL_PROVIDER_ORDER` seeds the default provider order. Runtime provider state is stored in Redis at `hub:email:providers:config`.

Example:

```bash
SMTP_HOST=stalwart.mail.svc.cluster.local
SMTP_PORT=587
SMTP_DEFAULT_USER=hello@mail.rin.ci
SMTP_DEFAULT_PASS=change-me
SMTP_DEFAULT_FROM=hello@mail.rin.ci
EMAIL_PROVIDER_ORDER=smtp,zoho,resend
ZOHO_SMTP_USER=hello@example.com
ZOHO_SMTP_PASS=zoho-app-password
RESEND_API_KEY=re_xxxxxxxxx
RESEND_DEFAULT_FROM=noreply@send.rin.ci
RESEND_ENDPOINT=https://api.resend.com/emails
```

Update live provider routing:

```bash
curl -X PUT http://localhost:3000/api/emails/providers \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"order":["zoho","resend","smtp"],"enabled":{"smtp":true,"zoho":true,"resend":true}}'
```

## Auth

All `/api/*` routes require one of:

- `Authorization: Bearer <SERVICE_KEY>`
- `Authorization: Bearer <generated hub API key>` (`hub_...`)
- A Better Auth session cookie (dashboard users)

Dashboard users sign in through Better Auth, mounted at `/api/identity`:
email + password (email verification required, reset by email), and Google
or GitHub when `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` or
`GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` are set. OAuth callback URLs are
`{BETTER_AUTH_URL}/api/identity/callback/google` and `.../callback/github`.
Trusted SSO headers (Cloudflare Access) no longer authenticate anything.

Auth settings: `BETTER_AUTH_URL` (public API URL), `BETTER_AUTH_SECRET`
(32+ chars, required in production, keep it stable), `DASHBOARD_URL` (links
in emails), `AUTH_TRUSTED_ORIGINS` (dashboard origins, comma separated),
`AUTH_COOKIE_DOMAIN` (e.g. `rin.ci` when the dashboard and API are on
different subdomains) and `AUTH_DISABLE_SIGNUP` (`true` turns off email +
password self sign-up).

API keys act on the tenant they were created in. Signed-in users and the
service key pick a tenant with `x-tenant-id: <tenant id or slug>`; without
it, users get their first tenant and the service key gets the `default`
tenant. Existing users have no password: they sign in with Google/GitHub
using the same email (accounts link automatically) or use "Forgot password".

Useful endpoints:

- `GET /api/auth/me`
- `POST /api/auth/api-keys`
- `GET /api/emails/providers`
- `PUT /api/emails/providers`
- `POST /api/emails`
- `POST /api/emails/send`
- `GET /api/dashboard?scope=mine`
- `GET /api/dashboard/usage?scope=mine&limit=50`
- `GET /api/dashboard/logs?scope=mine&limit=50`
- `GET /api/tenants`, `POST /api/tenants`
- `GET|PATCH /api/tenants/current`
- `/api/tenants/current/members`, `/domains`, `/invitations`, `/email-providers`

Full setup and integration docs: [docs/integration.md](docs/integration.md).

## License

Rinci Hub is free software, licensed under the
[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).

You may use, modify and self-host it. If you run a modified version as a
network service, the AGPL requires you to offer its users the corresponding
source code of your version.
