# @rinci/hub Integration Guide

This guide covers setup, authentication, email sending, provider fallback, and local development.

## Base URL

Local Bun:

```text
http://localhost:3000
```

Production:

```text
https://hub.rin.ci
```

All application routes are under `/api`.

## Authentication

Every `/api/*` route requires one of these:

- `Authorization: Bearer <SERVICE_KEY>`
- `Authorization: Bearer <generated hub API key>` (`hub_...`)
- A Better Auth session cookie (dashboard users)

For server-to-server integrations, use a generated hub API key when possible. Use `SERVICE_KEY` for bootstrap/admin flows. Trusted SSO headers (Cloudflare Access) no longer authenticate anything.

Dashboard sign-in is handled by Better Auth, mounted at `/api/identity`: email + password (email verification required, reset by email), Google and GitHub. API keys are verified by Better Auth's api-key plugin; existing `hub_...` keys keep working. Existing users have no password: they sign in with Google/GitHub using the same email (accounts link automatically) or use "Forgot password" to set one.

Hub is multi-tenant. An API key always acts on the tenant it was created in. Signed-in users and service-key callers choose a tenant with `x-tenant-id: <tenant id or slug>` (the service key defaults to the `default` tenant). New tenants can only send from DNS-verified domains through their own providers. See [multi-tenancy.md](multi-tenancy.md) for tenants, domains, providers, limits and log fields.

## Environment Setup

Required app settings:

```bash
PORT=3000
SERVICE_KEY=change-this-to-a-long-random-secret
REDIS_URL=redis://localhost:6379
DATABASE_URL=postgres://hub:password@localhost:5432/hub
```

For the self-hosted cluster, use internal Kubernetes services:

```bash
REDIS_URL=redis://:<password>@dragonfly.mail.svc.cluster.local:6379
DATABASE_URL=postgres://hub:<password>@postgres.mail.svc.cluster.local:5432/hub
SMTP_HOST=stalwart.mail.svc.cluster.local
SMTP_PORT=587
```

Sign-in settings (Better Auth):

```bash
BETTER_AUTH_URL=https://hub.rin.ci
BETTER_AUTH_SECRET=<32+ random characters>
DASHBOARD_URL=https://in.rin.ci # set to your dashboard URL
AUTH_TRUSTED_ORIGINS=https://in.rin.ci # set to your dashboard URL
AUTH_COOKIE_DOMAIN=rin.ci
AUTH_DISABLE_SIGNUP=false
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

`BETTER_AUTH_URL` is the public API URL; register `{BETTER_AUTH_URL}/api/identity/callback/google` and `{BETTER_AUTH_URL}/api/identity/callback/github` as the OAuth callback URLs. `BETTER_AUTH_SECRET` is required in production and must stay stable. `DASHBOARD_URL` is used in verification, password-reset and invitation emails. Sessions are cookies: when the dashboard and API are on different subdomains, set `AUTH_COOKIE_DOMAIN` to the parent domain and list the dashboard origin(s) in `AUTH_TRUSTED_ORIGINS` (comma separated). Each social provider is enabled only when both its client id and secret are set. `AUTH_DISABLE_SIGNUP=true` turns off email + password self sign-up (invitations and social sign-in still work).

`mail/dragonfly-secret` keeps `INTERNAL_REDIS_URL` for Hub pods. Do not expose Redis through the server public IP.

SMTP is the primary email provider:

```bash
SMTP_HOST=stalwart.mail.svc.cluster.local
SMTP_PORT=587
SMTP_DEFAULT_USER=hello@mail.rin.ci
SMTP_DEFAULT_PASS=change-me
SMTP_DEFAULT_FROM=hello@mail.rin.ci
SMTP_RYU_PASS=change-me
SMTP_RYU_FROM=Ryu
EMAIL_PROVIDER_ORDER=smtp,zoho,resend
```

`EMAIL_PROVIDER_ORDER` is a comma-separated list. Supported values are `smtp`, `zoho`, and `resend`. It seeds the default runtime config. Provider order and enabled/disabled state are stored in Redis at `hub:email:providers:config`.

Zoho is an optional SMTP provider:

```bash
ZOHO_SMTP_HOST=smtp.zoho.com
ZOHO_SMTP_PORT=465
ZOHO_SMTP_USER=hello@example.com
ZOHO_SMTP_PASS=zoho-app-password
ZOHO_SMTP_FROM=hello@example.com
```

Resend is an optional HTTP API provider:

```bash
RESEND_API_KEY=re_xxxxxxxxx
RESEND_DEFAULT_FROM=noreply@send.rin.ci
RESEND_ENDPOINT=https://api.resend.com/emails
```

## Local Development

Install dependencies:

```bash
bun install
```

Prepare the database:

```bash
bun run db:generate
bun run db:migrate
```

Run the API and BullMQ worker:

```bash
bun run dev
```

## OpenAPI Docs

The API ships with OpenAPI through `@elysiajs/openapi`. Start the server and open the generated docs route exposed by that plugin.

The root health check verifies the app, Postgres, and Redis connections:

```bash
curl http://localhost:3000/
```

## Check Email Providers

Use this endpoint to verify non-secret provider setup:

```bash
curl http://localhost:3000/api/emails/providers \
  -H "Authorization: Bearer $HUB_API_KEY"
```

## Update Email Provider Routing

Manager, admin, and service users can update provider order and on/off state. The config is persisted in Redis:

```bash
curl -X PUT http://localhost:3000/api/emails/providers \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "order": ["zoho", "resend", "smtp"],
    "enabled": {
      "smtp": true,
      "zoho": true,
      "resend": true
    }
  }'
```

## Send Email

Minimal request:

```bash
curl http://localhost:3000/api/emails/send \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "x-idempotency-key: welcome-user-123" \
  -d '{
    "to": "team@example.com",
    "subject": "Hello",
    "body": "Sent from hub."
  }'
```

Send HTML through the single `body` field. The service derives the plain-text fallback automatically:

```json
{
  "to": "team@example.com",
  "subject": "HTML email",
  "body": "<h1>Welcome</h1><p>Welcome to Rinci Hub.</p>"
}
```

Use a configured SMTP account:

```json
{
  "account": "ryu",
  "to": "team@example.com",
  "subject": "Hello from Ryu",
  "body": "Sent through the ryu account."
}
```

Successful enqueue response:

```json
{
  "queued": true
}
```

## Provider Flow

1. `/api/emails/send` queues the email job in BullMQ.
2. The background worker resolves SMTP account and sender details.
3. The worker reads Redis-backed provider config, falling back to `EMAIL_PROVIDER_ORDER` defaults when Redis config is absent.
4. Each configured provider is tried in order until one succeeds.
5. Resend sends use HTTP `POST /emails`.
6. Resend sends use `Idempotency-Key: hub-email/<jobId>` when a queue job id is available.

## Production Notes

Set secrets with Kubernetes secrets or GitHub Actions secrets.

The API and worker pods run a `migrate` init container (`bun run src/db/migrate.ts`) that applies pending DB migrations and converts legacy BullMQ repeatable cron tasks before the new version starts. The deploy workflow updates its image too.
