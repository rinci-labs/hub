# @rinci/hub Integration Guide

This guide covers setup, authentication, email sending, provider fallback, and local development.

## Base URLs

Local Bun:

```text
http://localhost:3000
```

Cloudflare Workers:

```text
https://<your-worker-domain>
```

All application routes are under `/api`.

## Authentication

Every `/api/*` route requires one of these:

- `Authorization: Bearer <SERVICE_KEY>`
- `Authorization: Bearer <generated hub API key>`
- A trusted SSO email header configured by `AUTH_SSO_EMAIL_HEADERS`

For server-to-server integrations, use a generated hub API key when possible. Use `SERVICE_KEY` for bootstrap/admin flows.

## Environment Setup

Required app settings:

```bash
PORT=3000
SERVICE_KEY=change-this-to-a-long-random-secret
REDIS_URL=redis://localhost:6379
```

For the self-hosted cluster, use internal Kubernetes services:

```bash
REDIS_URL=redis://:<password>@dragonfly.mail.svc.cluster.local:6379
DATABASE_URL=postgres://rinci_hub:<password>@postgres.mail.svc.cluster.local:5432/rinci_hub
SMTP_HOST=stalwart.mail.svc.cluster.local
SMTP_PORT=587
```

`mail/dragonfly-secret` keeps `INTERNAL_REDIS_URL` for Hub pods and `REDIS_URL`
for the optional local Cloudflare Access listener. Hub should use the internal
URL when it runs in the same cluster.

For access through Cloudflare Access TCP, run the API with `cloudflared`
available and set:

```bash
REDIS_URL=redis://:<password>@127.0.0.1:16379
REDIS_TUNNEL_HOSTNAME=dragonfly-mail.rin.ci
REDIS_TUNNEL_LOCAL_HOST=127.0.0.1
REDIS_TUNNEL_LOCAL_PORT=16379
```

The API starts the supported client-side tunnel command before creating the
Redis client:

```bash
cloudflared access tcp --hostname dragonfly-mail.rin.ci --url 127.0.0.1:16379
```

Redis clients should not connect directly to `dragonfly-mail.rin.ci:6379`.
Cloudflare Access TCP is not a raw Redis listener on port 6379; it is reached
through the local `cloudflared access tcp` listener. For database tools such as
Redis JDBC/DataGrip, keep SSL/TLS disabled and connect to:

```txt
Host: 127.0.0.1
Port: 16379
SSL: disabled
Password: <mail/dragonfly-secret password>
```

To avoid running the command manually, run `cloudflared access tcp` as a user
service on the machine that runs the Redis client, or use Cloudflare WARP
private-network routing. Do not expose Redis through the server public IP.

Database settings:

```bash
DATABASE_URL=postgres://rinci_hub:password@postgres.mail.svc.cluster.local:5432/rinci_hub
DATABASE_POOL_SIZE=5
```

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

`EMAIL_PROVIDER_ORDER` is a comma-separated list. Supported values are `smtp`, `zoho`, and `resend`. It seeds the default runtime config. Provider order and enabled/disabled state are stored in Redis at `hub:email:providers:config`, and the processor reads that Redis config for each job.

Zoho is an optional SMTP provider. It is used when it appears in `EMAIL_PROVIDER_ORDER` and both `ZOHO_SMTP_USER` and `ZOHO_SMTP_PASS` are set:

```bash
ZOHO_SMTP_HOST=smtp.zoho.com
ZOHO_SMTP_PORT=465
ZOHO_SMTP_USER=hello@example.com
ZOHO_SMTP_PASS=zoho-app-password
ZOHO_SMTP_FROM=hello@example.com
```

Resend is an optional HTTP API provider. It is used when it appears in `EMAIL_PROVIDER_ORDER` and `RESEND_API_KEY` is set:

```bash
RESEND_API_KEY=re_xxxxxxxxx
RESEND_DEFAULT_FROM=noreply@send.rin.ci
RESEND_ENDPOINT=https://api.resend.com/emails
```

`RESEND_DEFAULT_FROM` should use a verified Resend domain. It defaults to `noreply@send.rin.ci`, and Resend sends prefer that provider sender over request-level SMTP sender overrides.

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

Run with Bun and BullMQ:

```bash
bun run dev
```

Run in the Cloudflare Workers emulator:

```bash
bun run dev:cf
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

Example response:

```json
{
  "primary": "smtp",
  "fallback": "zoho",
  "order": ["smtp", "zoho", "resend"],
  "providers": [
    {
      "name": "smtp",
      "order": 0,
      "role": "primary",
      "configured": true,
      "host": "mail.example.com:587",
      "accounts": ["noreply", "ryu"]
    },
    {
      "name": "zoho",
      "order": 1,
      "role": "fallback",
      "configured": true,
      "host": "smtp.zoho.com:465",
      "accounts": ["hello@example.com"]
    },
    {
      "name": "resend",
      "order": 2,
      "role": "fallback",
      "configured": true,
      "endpoint": "https://api.resend.com/emails"
    }
  ]
}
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

Disable a provider without removing its credentials:

```bash
curl -X PUT http://localhost:3000/api/emails/providers \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "enabled": {
      "resend": false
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

Override the sender:

```json
{
  "from": {
    "name": "Rinci Hub",
    "email": "noreply@example.com"
  },
  "to": "team@example.com",
  "subject": "Custom sender",
  "body": "Sent with a custom from address."
}
```

Outgoing email always uses `Rinci` as the `From` display name. SMTP sends default to `hello@mail.rin.ci`; Resend sends prefer `RESEND_DEFAULT_FROM`, so the sender stays on the verified `send.rin.ci` domain.

Use ad-hoc SMTP credentials for a single request:

```json
{
  "smtp": {
    "host": "mail.example.com",
    "port": 587,
    "user": "noreply@example.com",
    "pass": "smtp-password"
  },
  "to": "team@example.com",
  "subject": "Ad-hoc SMTP",
  "body": "Sent with request-provided SMTP credentials."
}
```

Successful enqueue response:

```json
{
  "queued": true
}
```

## Provider Flow

1. `/api/emails/send` queues the email job.
2. The background processor resolves SMTP account and sender details.
3. The processor reads the Redis-backed provider config, falling back to `EMAIL_PROVIDER_ORDER` defaults when Redis config is absent.
4. Each configured provider is tried in order until one succeeds.
5. Resend sends use HTTP `POST /emails`.
6. Resend sends use `Idempotency-Key: hub-email/<jobId>` when a queue job id is available.

## Production Notes

Set secrets with your deployment secret manager. For Cloudflare Workers, use:

```bash
wrangler secret put SERVICE_KEY
wrangler secret put SMTP_DEFAULT_USER
wrangler secret put SMTP_DEFAULT_PASS
wrangler secret put SMTP_RYU_PASS
wrangler secret put ZOHO_SMTP_USER
wrangler secret put ZOHO_SMTP_PASS
wrangler secret put RESEND_API_KEY
```

Set provider order as a normal environment variable or secret to seed Redis defaults:

```bash
wrangler secret put EMAIL_PROVIDER_ORDER
```

Configure the `EMAIL_QUEUE` binding in `wrangler.jsonc` and keep Redis only for Bun/BullMQ local or non-Workers deployments.
