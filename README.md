# Rinci Hub

A self-hostable, multi-tenant API for sending email, calling AI models, calling outside APIs through pooled accounts, running workflows and metering usage, with a dashboard to manage it.

Hosted: dashboard at [in.rin.ci](https://in.rin.ci), API at `https://hub.rin.ci/api`. Licence: [AGPL-3.0-only](LICENSE).

## What it does

- **Email**: a Resend-compatible `POST /api/emails` that queues delivery through SMTP, with optional Zoho SMTP and Resend fallbacks. Tenants verify their sender domains and can bring their own providers. See [email](docs/email.md).
- **AI gateway**: one API (`/api/ai/chat`, `/api/ai/chat/stream`) in front of Anthropic, Gemini and OpenAI-compatible servers (OpenRouter, Groq, vLLM, Ollama), with per-tenant keys, fallback models, quotas and token and cost metering. See [AI gateway](docs/ai-gateway.md).
- **Service gateway**: call Firecrawl, Tavily, Exa, Serper, Brave, Jina or any HTTP API through `/api/services/<service>/...` using several accounts per service, with failover on rate limits and spent credit. Keys stay encrypted on the hub. See [services](docs/services.md).
- **Workflows**: graphs of `llm`, `http`, `email` and `transform` steps with templated data passing, branching, retries and cron schedules, run on the job queue. See [workflows](docs/workflows.md).
- **Usage and limits**: every email, AI call, service call, task and workflow run is recorded per tenant (`/api/usage`), with per-tenant rate limits and budgets. See [usage and limits](docs/usage-and-limits.md).
- **Tenants**: organizations with members, roles, invitations, sender domains and their own providers. Every key, event and log belongs to one tenant. See [tenants](docs/tenants.md).
- **Authentication**: dashboard sign-in with [Better Auth](https://www.better-auth.com) (email and password, Google, GitHub), scoped API keys bound to a tenant, and a service key for administration. Admins set sign-in options in the dashboard: open or closed sign-up, allowed email domains, email verification, Cloudflare Turnstile, a leaked-password check and two-factor sign-in with an authenticator app. On a fresh install the first account becomes the admin. See [authentication](docs/authentication.md#sign-in-settings).
- **Dashboard**: a React app for usage, logs, email events, AI providers, service accounts, workflows, tenant settings and users, with runtime branding for self-hosted installs. See [branding](docs/branding.md).

## Quick start

### Hosted

1. Sign in at [in.rin.ci](https://in.rin.ci).
2. Create an API key for your tenant ([authentication](docs/authentication.md)).
3. Call `https://hub.rin.ci/api` with `Authorization: Bearer <key>`.

### Self-hosted

You need Docker with Compose v2 and an SMTP server (or the bundled Mailpit test inbox).

```bash
git clone https://github.com/rinci-labs/hub.git && cd hub
cp .env.selfhost.example .env   # set PUBLIC_URL, the four secrets and SMTP
docker compose up -d            # pulls the images; dashboard and API on http://localhost:8080
```

HTTPS, the first admin account, backups and upgrades: [self-hosting](docs/self-hosting.md). Cloudflare Pages with Coolify: [deployment-coolify](docs/deployment-coolify.md). Kubernetes: [deployment-kubernetes](docs/deployment-kubernetes.md).

## Examples

Set `HUB=https://hub.rin.ci` (or your own `PUBLIC_URL`) and `KEY` to an API key with the matching scope (`emails:send`, `ai:invoke`, `services:invoke`).

Send an email (the `from` address must be on one of your tenant's verified domains):

```bash
curl -X POST "$HUB/api/emails" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"from":"hello@example.com","to":"you@example.com","subject":"Hi","text":"Sent through Rinci Hub"}'
```

Ask a model:

```bash
curl -X POST "$HUB/api/ai/chat" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"anthropic/claude-sonnet-5-5","prompt":"Say hello in one sentence."}'
```

Call a service through your pooled accounts (here Firecrawl):

```bash
curl -X POST "$HUB/api/services/firecrawl/v1/scrape" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}'
```

## Documentation

All guides are in [`docs/`](docs/README.md).

| Guide | What it covers |
| --- | --- |
| [Getting started](docs/getting-started.md) | First API key and first calls. |
| [Authentication](docs/authentication.md) | Sign-in, API keys, scopes, the service key, picking a tenant. |
| [Tenants](docs/tenants.md) | Organizations, members, roles, invitations, sender domains. |
| [Email](docs/email.md) | Sending, providers, fallback, delivery events. |
| [AI gateway](docs/ai-gateway.md) | Chat and streaming, model routing, tenant providers, budgets. |
| [Services](docs/services.md) | Service gateway, accounts, failover rules. |
| [Workflows](docs/workflows.md) | Step types, templating, branching, retries, schedules. |
| [Usage and limits](docs/usage-and-limits.md) | Metering, rate limits, quotas. |
| [API reference](docs/api-reference.md) | Every route under `/api`. |
| [Configuration](docs/configuration.md) | Environment variables. |
| [Self-hosting](docs/self-hosting.md) | Docker Compose install and operations. |
| [Branding](docs/branding.md) | Name, logo and colours for a self-hosted dashboard. |
| [Architecture](docs/architecture.md) | How the API, worker, queue and database fit together. |
| [Development](docs/development.md) | Local setup, tests and conventions. |
| [Cloudflare Pages and Coolify](docs/deployment-coolify.md) | Dashboard as a static site, API on a server with Coolify. |
| [Kubernetes deployment](docs/deployment-kubernetes.md) | The manifests in `infra/`. |

The API also serves an OpenAPI description at `/openapi`.

## Project layout

```text
apps/api              Bun + Elysia API and BullMQ worker (Postgres via Drizzle, Redis-protocol queue)
apps/api/drizzle      SQL migrations
apps/dashboard        Vite + React dashboard
apps/redis-gateway    Small HTTP gateway in front of Redis clusters (not part of the Compose stack)
packages/api-client   Typed Eden client for the API, used by the dashboard
docs                  Guides
deploy/Caddyfile      Reverse proxy for the self-hosted web container
branding              Example runtime branding for self-hosted installs
infra                 Kubernetes manifests, Flux config and bootstrap script
compose.yaml          Self-hosted stack (compose.tls.yaml adds HTTPS)
```

## Development

```bash
bun install
cp apps/api/.env.example apps/api/.env.local   # needs Postgres and Redis/Valkey
bun run db:migrate
bun run dev              # API on :3000 and the worker
bun run dev:dashboard    # dashboard on :5173
```

In development the dashboard calls the API started by `bun run dev` at `http://localhost:3000`; set `VITE_API_BASE_URL` (for example in `apps/dashboard/.env.local`) to point it elsewhere.

Tests, type checks, migrations and conventions: [development](docs/development.md). Notes for AI coding agents: [AGENTS.md](AGENTS.md).

## Contributing and security

- How to propose changes: [CONTRIBUTING.md](CONTRIBUTING.md).
- Report vulnerabilities privately: [SECURITY.md](SECURITY.md). Do not open public issues for them.
- Community standards: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Licence

Rinci Hub is free software under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). You may use, modify and self-host it; if you run a modified version as a network service, you must offer its users the corresponding source code of your version.
