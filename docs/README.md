# Rinci Hub documentation

Guides for using, running and extending Rinci Hub. The project overview is in the [repository README](../README.md).

## Start

- [Getting started](getting-started.md): get an API key and make your first email, AI and service calls.
- [Authentication](authentication.md): dashboard sign-in, API keys and scopes, the service key, choosing a tenant with `x-tenant-id`.
- [Tenants](tenants.md): organizations, members and roles, invitations, verified sender domains.

## Use the API

- [Email](email.md): the Resend-compatible send endpoint, providers, fallback order and delivery events.
- [Email templates](email-templates.md): reusable emails with `{{ variables }}`, sending by slug, the starter library.
- [AI gateway](ai-gateway.md): chat and streaming, model names and routing, tenant providers, fallback and budgets.
- [Services](services.md): call Firecrawl, Tavily, Exa, Serper, Brave, Jina or any HTTP API through pooled accounts with failover.
- [Workflows](workflows.md): `llm`, `http`, `email` and `transform` steps, templating, branching, retries and schedules.
- [Usage and limits](usage-and-limits.md): what is metered, rate limits, quotas and token budgets.
- [API reference](api-reference.md): every route under `/api`, with request and response shapes.

## Run it yourself

- [Self-hosting](self-hosting.md): Docker Compose install, HTTPS, first admin, backups, upgrades, troubleshooting.
- [Configuration](configuration.md): every environment variable and its default.
- [Branding](branding.md): name, logo, colours and landing page of a self-hosted dashboard, without a rebuild.
- [Cloudflare Pages and Coolify](deployment-coolify.md): the dashboard as a static site, the API on a server with Coolify, email through Amazon SES. How the hosted hub runs.
- [Kubernetes deployment](deployment-kubernetes.md): the manifests and Flux setup in `infra/`.

## Build on it

- [Architecture](architecture.md): API, worker, queue, database and dashboard, and how a request flows through them.
- [Development](development.md): local setup, tests, type checks, migrations and code conventions.
- [AGENTS.md](../AGENTS.md): rules and commands for AI coding agents (and a quick map for humans).
- [Contributing](../CONTRIBUTING.md): how to propose a change.
