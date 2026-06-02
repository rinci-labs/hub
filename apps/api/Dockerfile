FROM oven/bun:1.2-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/dashboard/package.json ./apps/dashboard/package.json
COPY apps/redis-gateway/package.json ./apps/redis-gateway/package.json
COPY packages/api-client/package.json ./packages/api-client/package.json
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.2-alpine
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/src ./apps/api/src

ENV PORT=3000
EXPOSE 3000

USER bun
# Override CMD for the worker: ["bun", "run", "src/infra/worker.ts"]
WORKDIR /app/apps/api
CMD ["bun", "run", "src/index.ts"]
