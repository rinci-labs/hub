FROM oven/bun:1.2-alpine AS deps
WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.2-alpine
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src

ENV PORT=3000
EXPOSE 3000

USER bun
# Override CMD for the worker: ["bun", "run", "src/infra/worker.ts"]
CMD ["bun", "run", "src/index.ts"]
