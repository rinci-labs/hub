# @rinci/hub

A fast, edge-ready email relay API built with [Elysia](https://elysiajs.com/) and Cloudflare Workers. Features background queue processing natively via Cloudflare Queues or BullMQ.

## Features

- **Edge-Ready**: Deploy directly to Cloudflare Workers natively.
- **Background Queues**: Processes email sending via `EMAIL_QUEUE` binding (Cloudflare) or `BullMQ` + Redis (Bun/Node).
- **Type-Safe**: End-to-end validation with Zod and TypeScript.
- **Secure**: Single-source-of-truth environment variables (`.env.local`) with token-based HTTP Authorization.

## Architecture

- **API Layer**: `Elysia` running locally on Bun or on the edge via Cloudflare adapter.
- **Queues**: Enqueues email jobs, returning `200 OK` instantly to clients.
- **Processor**: Picks up jobs and routes them through SMTP via `nodemailer`.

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

3. **Start Development Server**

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

## Deployment

Deploy directly to Cloudflare Workers:

```bash
bun run deploy
```

> **Note:** For production, ensure your Worker secrets and `EMAIL_QUEUE` bindings are configured correctly via the Cloudflare dashboard or `wrangler secret put`.
