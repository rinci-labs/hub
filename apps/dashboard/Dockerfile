# Dashboard + reverse proxy for self-hosting (see docs/self-hosting.md).
# Build context: repository root.
#   docker build -f apps/dashboard/Dockerfile -t rinci-hub-web .
FROM oven/bun:1.4-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/dashboard/package.json ./apps/dashboard/package.json
COPY apps/redis-gateway/package.json ./apps/redis-gateway/package.json
COPY packages/api-client/package.json ./packages/api-client/package.json
RUN bun install --frozen-lockfile
COPY packages ./packages
COPY apps/api/src ./apps/api/src
COPY apps/dashboard ./apps/dashboard
# Rendered by the docs pages.
COPY docs ./docs
# "same-origin": the dashboard calls the API on its own origin, through Caddy.
ARG VITE_API_BASE_URL=same-origin
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
# "off": a self-hosted install opens on sign-in (or first-run setup) instead of
# the marketing landing page. branding.json `landing.enabled` still overrides
# it at runtime. The hosted dashboard on Cloudflare Pages does not set this, so
# it keeps its landing page. Build with --build-arg VITE_LANDING=on to keep it.
ARG VITE_LANDING=off
ENV VITE_LANDING=$VITE_LANDING
RUN cd apps/dashboard && bun run build

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/dashboard/dist /srv
