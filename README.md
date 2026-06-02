# @rinci/hub

A Bun/Elysia email relay and task API for the Rinci Hub cluster.

## Features

- **Bun API**: Elysia HTTP server running in Kubernetes.
- **Background Queues**: BullMQ workers backed by Dragonfly/Redis.
- **Persistence**: Postgres via Drizzle ORM.
- **Email Providers**: SMTP/Stalwart primary delivery with optional Zoho SMTP and Resend fallback.
- **Auth Hub**: Service-key auth, generated per-user API keys, and trusted SSO email headers.
- **Dashboard APIs**: Usage, auth events, application logs, and email event history.

## Architecture

- `apps/api`: Bun API and BullMQ worker.
- `apps/dashboard`: Vite React dashboard.
- `packages/api-client`: Eden client and shared API response types.
- `infra/kubernetes/mail`: internal Postgres, Dragonfly, and Stalwart services.
- `infra/kubernetes/hub`: API, worker, routing, network policy, and CI deploy RBAC.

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
DATABASE_URL=postgres://rinci_hub:<password>@postgres.mail.svc.cluster.local:5432/rinci_hub
SMTP_HOST=stalwart.mail.svc.cluster.local
SMTP_PORT=587
```

The API image is published by GitHub Actions to:

```text
ghcr.io/rinci-labs/hub-api
```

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
- `Authorization: Bearer <generated hub API key>`
- A trusted SSO email header such as `cf-access-authenticated-user-email`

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

Full setup and integration docs: [docs/integration.md](docs/integration.md).
