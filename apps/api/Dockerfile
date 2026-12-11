FROM oven/bun:1.4-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/dashboard/package.json ./apps/dashboard/package.json
COPY apps/redis-gateway/package.json ./apps/redis-gateway/package.json
COPY packages/api-client/package.json ./packages/api-client/package.json
RUN bun install --frozen-lockfile

FROM oven/bun:1.4-alpine
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY package.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/src ./apps/api/src
# Applied by the migrate init container (src/db/migrate.ts) before each rollout.
COPY apps/api/drizzle ./apps/api/drizzle

ENV PORT=3000
EXPOSE 3000

# The Cloudflare wizard writes the tunnel token here. A fresh named volume
# mounted at this path copies the directory's owner, so the API can write it.
RUN mkdir -p /var/lib/hub/cloudflared && chown -R bun:bun /var/lib/hub && chmod 700 /var/lib/hub/cloudflared

USER bun
# Override CMD for the worker: ["bun", "run", "src/infra/worker.ts"]
WORKDIR /app/apps/api
CMD ["bun", "run", "src/index.ts"]
