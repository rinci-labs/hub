# Build stage: install the workspace and bundle the API, worker and
# scripts into dist/. Only the bundle reaches the final image, so it needs
# no node_modules (the image is a few MB on top of the Bun base instead of
# ~170 MB of dependencies, and most releases pull only that small layer).
FROM oven/bun:1.4-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/dashboard/package.json ./apps/dashboard/package.json
COPY apps/redis-gateway/package.json ./apps/redis-gateway/package.json
COPY packages/api-client/package.json ./packages/api-client/package.json
RUN bun install --frozen-lockfile
COPY apps/api/tsconfig.json ./apps/api/tsconfig.json
COPY apps/api/src ./apps/api/src
WORKDIR /app/apps/api
# Identifiers are kept (no --minify-identifiers) so stack traces stay readable.
# bun build replaces process.env.NODE_ENV with "development" unless told
# otherwise; the define keeps it a runtime read, and the grep fails the
# build if that ever stops working.
RUN bun build src/index.ts src/infra/worker.ts src/db/migrate.ts src/db/promote-admin.ts \
      --target bun --minify-syntax --minify-whitespace \
      --define 'process.env.NODE_ENV=process.env.NODE_ENV' --outdir dist \
    && grep -q 'process.env.NODE_ENV' dist/index.js

FROM oven/bun:1.4-alpine
WORKDIR /app/apps/api
COPY --from=build /app/apps/api/dist ./dist
# Applied by the migrate job (src/db/migrate.ts) before each rollout.
COPY apps/api/drizzle ./drizzle
# Keep `bun run src/<entry>.ts` working: see apps/api/docker/README.md.
COPY apps/api/docker/src ./src

ENV PORT=3000
EXPOSE 3000

# The Cloudflare wizard writes the tunnel token here. A fresh named volume
# mounted at this path copies the directory's owner, so the API can write it.
RUN mkdir -p /var/lib/hub/cloudflared && chown -R bun:bun /var/lib/hub && chmod 700 /var/lib/hub/cloudflared

USER bun
# Override CMD for the worker: ["bun", "run", "src/infra/worker.ts"]
CMD ["bun", "run", "src/index.ts"]
