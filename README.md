# @rinci/hub

A fast, edge-ready email relay API built with [Elysia](https://elysiajs.com/) and Cloudflare Workers. Features background queue processing natively via Cloudflare Queues or BullMQ.

## Features

- **Edge-Ready**: Deploy directly to Cloudflare Workers natively.
- **Background Queues**: Processes email sending via `EMAIL_QUEUE` binding (Cloudflare) or `BullMQ` + Redis (Bun/Node).
- **Type-Safe**: End-to-end validation with Zod and TypeScript.
- **Auth Hub**: Supports service-key auth, generated per-user API keys, and trusted SSO email headers.
- **Usage Dashboard APIs**: Stores per-user API usage, auth events, and application error logs in Postgres via Drizzle.

## Architecture

- **API Layer**: `Elysia` running locally on Bun or on the edge via Cloudflare adapter.
- **Dashboard App**: `apps/dashboard` is a Cloudflare Pages React app using Tailwind CSS, shadcn/ui, and Eden Treaty.
- **Shared API Client**: `packages/api-client` exports the Eden client and response helper types from the API contract, so the dashboard does not maintain manual DTOs.
- **Queues**: Enqueues email jobs, returning `200 OK` instantly to clients.
- **Processor**: Picks up jobs, sends through SMTP/Zoho via `nodemailer`, and can fall back to Resend over HTTP.
- **Persistence**: Drizzle ORM models Postgres tables for users, API keys, API usage, auth events, and logs.

## Local Development

We use `.env.local` as the single source of truth for secrets. Our `dev:cf` script automatically syncs these to `.dev.vars` for Wrangler.

1. **Clone & Install**
   ```bash
   bun install
   ```

2. **Configure Environment**
   Copy `.env.example` to `.env.local` and add your keys:
   ```bash
   cp .env.example .env.local
   ```

3. **Prepare Postgres**
   ```bash
   bun run db:generate
   bun run db:migrate
   ```

4. **Start Development Server**

   **Option A: Cloudflare Workers Emulator (Recommended)**
   ```bash
   bun run dev:cf
   ```
   > Runs via Wrangler, natively executing Cloudflare Queues and Environment bindings.

   **Option B: Bun + BullMQ (Node.js style)**
   ```bash
   bun run dev
   ```
   > Starts the API and background Worker processes concurrently using Redis.

5. **Start Dashboard**
   ```bash
   bun run dev:dashboard
   ```
   Set `VITE_API_BASE_URL` to the Worker origin without `/api`, for example
   `https://hub.rin.ci`.

## Deployment

Deploy the API directly to Cloudflare Workers:

```bash
bun run deploy:api
```

For Cloudflare Workers Git builds, connect the `hub` Worker to this repository
with:

```txt
Root directory: apps/api
Build command: None
Deploy command: npx wrangler deploy
Version command: npx wrangler versions upload
Production branch: main
```

The Worker name in Cloudflare must match `name: "hub"` in
`apps/api/wrangler.jsonc`. Production secrets should be configured in the
Worker dashboard or with `wrangler secret put`; `.env.local` is only for local
development. D1 and Queue bindings are defined in `wrangler.jsonc`. Redis state
uses the `REDIS_URL` setting; the self-hosted cluster should source it from
`mail/dragonfly-secret` as `redis://:<password>@dragonfly.mail.svc.cluster.local:6379`.
Use `DATABASE_URL=postgres://rinci_hub:<password>@postgres.mail.svc.cluster.local:5432/rinci_hub`
and `SMTP_HOST=stalwart.mail.svc.cluster.local` for internal cluster traffic.
If the API runs outside the cluster, set `REDIS_TUNNEL_HOSTNAME=dragonfly-mail.rin.ci`
and point `REDIS_URL` at the local `cloudflared access tcp` listener.

Deploy the dashboard to Cloudflare Pages:

```bash
bun run deploy:dashboard
```

The dashboard app lives in `apps/dashboard` and stores the operator token in
`sessionStorage` only. For Cloudflare Pages Git builds, connect the same
repository with:

```txt
Root directory: apps/dashboard
Build command: bun run build
Build output directory: dist
Production branch: main
```

Set `VITE_API_BASE_URL` in the Pages project environment so the static app
points at the Worker API, for example `https://hub.rin.ci`.

## Email Providers

`EMAIL_PROVIDER_ORDER` seeds the default provider order. At runtime, provider order and on/off state are stored in Redis at `hub:email:providers:config`.

To enable Zoho SMTP and Resend as fallbacks when the default SMTP delivery fails, set:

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

Use the authenticated provider route to change live routing:

```bash
curl -X PUT http://localhost:3000/api/emails/providers \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"order":["zoho","resend","smtp"],"enabled":{"smtp":true,"zoho":true,"resend":true}}'
```

`RESEND_DEFAULT_FROM` should use a domain verified in Resend. It defaults to `noreply@send.rin.ci`, and Resend sends prefer that provider sender over request-level SMTP sender overrides.

`POST /api/emails/send` uses a single `body` field. Send plain text directly, or put HTML in `body`; the service derives the plain-text fallback automatically.

```json
{
  "to": "team@example.com",
  "subject": "HTML email",
  "body": "<h1>Welcome</h1><p>Welcome to Rinci Hub.</p>"
}
```

Outgoing email always uses `Rinci` as the `From` display name. SMTP sends default to `hello@mail.rin.ci`; Resend sends prefer `RESEND_DEFAULT_FROM`, so the sender stays on the verified `send.rin.ci` domain.

## Auth and Dashboard

All `/api/*` routes require one of:

- `Authorization: Bearer <SERVICE_KEY>`
- `Authorization: Bearer <generated hub API key>`
- A trusted SSO email header such as `cf-access-authenticated-user-email`

Useful endpoints:

- `GET /api/auth/me`
- `POST /api/auth/api-keys`
- `GET /api/emails/providers`
- `PUT /api/emails/providers`
- `POST /api/emails` (Resend-compatible send payload)
- `POST /api/emails/send`
- `GET /api/dashboard?scope=mine`
- `GET /api/dashboard/usage?scope=mine&limit=50`
- `GET /api/dashboard/logs?scope=mine&limit=50`

Full setup and API integration docs: [docs/integration.md](docs/integration.md).
