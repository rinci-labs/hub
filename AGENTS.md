# AGENTS.md

Instructions for AI coding agents working in this repository. Humans should start with [README.md](README.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Project overview

Rinci Hub is a self-hostable, multi-tenant API (email, AI gateway, service gateway, workflows, usage metering) with a React dashboard. It is a Bun workspace monorepo (`packageManager: bun@1.4.4`), licensed AGPL-3.0-only.

- API: Bun + [Elysia](https://elysiajs.com), Zod schemas, Postgres through Drizzle ORM, BullMQ jobs on a Redis-protocol server (Valkey, Redis or Dragonfly), Better Auth for sign-in and API keys. Every application route is under `/api`; `/`, `/health` and `/live` are health checks; OpenAPI is served by `@elysiajs/openapi`.
- Worker: the same codebase, entry `apps/api/src/infra/worker.ts`, processes email, task and workflow jobs.
- Dashboard: Vite + React 19, TanStack Query and Form, Tailwind 4, components from `@rinci/ui`. Hash routing.
- Hosted instance: dashboard `https://in.rin.ci`, API `https://hub.rin.ci/api`.

## Repo map

| Path | What it is |
| --- | --- |
| `apps/api/src/index.ts` | HTTP entry (`Bun.serve`), graceful shutdown. |
| `apps/api/src/app.ts` | Compiled Elysia app; exports the `App` type used by the Eden client. |
| `apps/api/src/core/server.ts` | Server setup: request logging, OpenAPI, security headers, global error handler, health routes, CORS, Better Auth mount at `/api/identity/*`, `/api` group. |
| `apps/api/src/routes/index.ts` | Registers every module controller. |
| `apps/api/src/middleware/` | `authHub` plugin (IP rate limit, request meta, usage and failure recording) and the `auth` macro. |
| `apps/api/src/config/` | Environment schema (`env.shared.ts`), lazy `env` proxy (`env.ts`), `.env` loader, SMTP/Resend config, Redis-stored platform email provider routing. |
| `apps/api/src/db/` | Drizzle schema (`schema.ts`), client, `migrate.ts` (production migrator with advisory lock), `promote-admin.ts`. |
| `apps/api/src/libs/` | Shared helpers: `auth` (Better Auth), `context` (per-request/job context), `errors`, `logger` (pino, redaction), `outbound` (SSRF checks), `queue*`, `rate-limit`, `redis`, `secrets` (SecretBox). |
| `apps/api/src/infra/` | Worker and job processors: email (`processor.ts`), tasks and webhooks (`task-processor.ts`), workflows (`workflow-processor.ts`), legacy schedule conversion. |
| `apps/api/src/modules/auth` | `/api/auth`: current user, API keys, register/login. |
| `apps/api/src/modules/dashboard` | `/api/dashboard`: summary, users, API keys, analytics, usage, logs, email events. |
| `apps/api/src/modules/email` | `/api/emails`: Resend-compatible send, legacy send, platform provider routing. |
| `apps/api/src/modules/tasks` | `/api/tasks`: queued and scheduled tasks, webhooks, event reminders. |
| `apps/api/src/modules/tenants` | `/api/tenants`: tenants, members, domains, invitations, tenant email providers; `policy.ts` (role checks) and `quota.ts`. |
| `apps/api/src/modules/ai` | `/api/ai`: chat, streaming chat, models, tenant AI providers; adapters per provider, routing and fallback. |
| `apps/api/src/modules/services` | `/api/services`: preset catalog (`catalog.ts`), accounts, the pass-through proxy with failover (`proxy.ts`). |
| `apps/api/src/modules/workflows` | `/api/workflows`: definitions, validation, runs, the engine, step implementations, templating. |
| `apps/api/src/modules/templates` | `/api/templates`: tenant email templates, the renderer (`render.ts`, shares path lookup with workflow templating) and the starter library (`library.ts`). |
| `apps/api/src/modules/usage` | `/api/usage` and `UsageMeter` (`meter.ts`). |
| `apps/api/Dockerfile`, `apps/api/docker/` | API image: `bun build` bundles `src/index.ts`, `src/infra/worker.ts`, `src/db/migrate.ts` and `src/db/promote-admin.ts` into `dist/`; `docker/src/` holds shims copied to those source paths so `bun run src/...` keeps working. A new entry point must be added to the `bun build` line and get a shim. |
| `apps/api/drizzle/` | Generated SQL migrations and Drizzle snapshots (`meta/`). |
| `apps/api/tests/` | API tests (`bun test`); `support/eden-env.ts` sets env before the app is imported. |
| `apps/dashboard/src/main.tsx` | Entry: loads branding, renders the landing page, lazy-loads sign-in, docs and the dashboard. |
| `apps/dashboard/src/dashboard-app.tsx` | Dashboard shell, sidebar and the built-in pages (overview, analytics, emails, usage, logs, users, settings). |
| `apps/dashboard/src/dashboard/` | Larger pages (`ai-page`, `services-page`, `workflows-page`, `tenant-page`, `auth-pages`) and `routes.ts` (page list, labels, groups). |
| `apps/dashboard/src/paths.ts` | Hash route constants and `dashboardPageIds`. |
| `apps/dashboard/src/components/ui/` | Thin wrappers that give `@rinci/ui` components the hub's look. |
| `apps/dashboard/src/components/kit/` | App building blocks: `FormModal`, `FormField`/`FormRow`, `ResourceTable`, `SectionCard`, `ConfirmProvider`/`useConfirm`. |
| `apps/dashboard/src/branding.ts` | Runtime branding: `/branding/branding.json` with what admins set in Settings > Branding (`GET /api/branding`) laid over it. |
| `apps/dashboard/src/config.ts`, `api.ts`, `auth-client.ts`, `session.ts` | API base URL, HTTP client, Better Auth client, session handling. |
| `apps/dashboard/src/docs-page.tsx` | In-app docs (`#/docs`); imports Markdown from `docs/` with `?raw`. |
| `apps/dashboard/public/` | Static files, including Cloudflare Pages `_headers` and `_redirects`, and `llms.txt`. |
| `apps/dashboard/tests/` | Dashboard tests: `components/`, `logic/`, `pages-build/`, `pages-core/`, `setup.ts`. |
| `apps/redis-gateway/` | Standalone HTTP gateway to one or more Redis clusters with per-account access. Not used by the API or Compose. |
| `packages/api-client/` | `createRinciApiClient` (Eden treaty over the API's `App` type) and helpers. |
| `docs/` | User and operator guides; index in `docs/README.md`. `docs/superpowers/` holds older design notes. |
| `deploy/Caddyfile` | Reverse proxy in the self-hosted `web` image: dashboard at `/`, API paths proxied, `/branding/*` served from disk. |
| `deploy/coolify.compose.yaml` | The hosted API stack in Coolify (`docs/deployment-coolify.md`). |
| `branding/` | `branding.example.json`; real `branding.json` and logos are gitignored. |
| `compose.yaml`, `compose.tls.yaml`, `.env.selfhost.example` | Self-hosted stack. |
| `infra/` | Kubernetes manifests (`kubernetes/hub`, `mail`, `gateway`, `cloudflare`), Flux (`flux/`), `scripts/bootstrap.sh`. |
| `.github/workflows/release.yml` | Builds `ghcr.io/rinci-labs/hub-api` and `hub-web` (amd64 + arm64, SBOM, provenance, attestation). Pull requests build only; `main` pushes `:main` and `:sha-<commit>`; tags `v1.2.3` push `:1.2.3`, `:1.2` and `:latest`. |
| `.github/workflows/deploy-api.yaml` | Calls Coolify's deploy webhook after a successful release run, or by hand; does nothing without the `COOLIFY_DEPLOY_WEBHOOK` secret. Builds nothing. |
| `.github/workflows/ci.yml` | Typecheck, lint, tests and the dashboard build for the API and the dashboard, on every pull request and push to `main`. |
| `.agents/skills/`, `skills-lock.json` | Agent skills installed for this repo (see below). |

## Commands

Run from the repository root unless noted. The shell on Windows is Git Bash.

| Task | Command |
| --- | --- |
| Install | `bun install` |
| API + worker (watch) | `bun run dev` |
| API only / worker only | `bun run --cwd apps/api dev` / `bun run --cwd apps/api dev:worker` |
| Dashboard | `bun run dev:dashboard` (Vite on 127.0.0.1:5173) |
| All tests | `bun run test` (API, then dashboard) |
| API / dashboard tests | `bun run test:api` / `bun run test:dashboard` |
| One API test file | `bun run --cwd apps/api test tests/services-proxy.test.ts` |
| Typecheck | `bun run typecheck` (API, dashboard and dashboard tests) |
| Typecheck redis-gateway | `bun run --cwd apps/redis-gateway typecheck` |
| Lint | `bun run lint` (oxlint over the API and dashboard sources and tests) |
| Build | `bun run build:all` (API typecheck, then dashboard build into `apps/dashboard/dist`) |
| Apply migrations (dev) | `bun run db:migrate` |
| Generate a migration | `cd apps/api && bunx drizzle-kit generate --name <short_name>` (or `bun run db:generate` for an auto-generated name) |
| Self-hosted stack | `docker compose up -d` (pulls images; add `--build` to build from source) |
| Release | Tag `vX.Y.Z` on `main` and push the tag; "Release images" publishes both images. |

Do not run `bun test` from the repository root: it would pick up the dashboard tests without their preload (`apps/dashboard/bunfig.toml` loads `tests/setup.ts`).

Local development needs Postgres and a Redis-protocol server matching `apps/api/.env.local` (copy `apps/api/.env.example`). API tests do not need either: database code is tested against a fake postgres-js client.

The dashboard in dev mode calls the API at `http://localhost:3000` (the `bun run dev` default) unless `VITE_API_BASE_URL` is set (`apps/dashboard/src/config.ts`).

### Migrations

1. Change `apps/api/src/db/schema.ts`.
2. Generate SQL: `cd apps/api && bunx drizzle-kit generate --name <short_name>`. `drizzle.config.ts` parses `DATABASE_URL`, so it must be set (from `apps/api/.env.local` or the environment) even though generation does not connect.
3. Review the SQL in `apps/api/drizzle/` and commit it together with `meta/_journal.json` and the new snapshot. Never edit a migration that has shipped; add a new one.
4. Apply locally with `bun run db:migrate`. Deployments apply them with `bun run src/db/migrate.ts` (Compose `migrate` service, Kubernetes init container).

On Windows, generate migrations in a Linux container instead of with the Windows install [unverified: the repository does not record why; follow it anyway]. This command keeps the container's Linux `node_modules` in anonymous volumes so it does not overwrite your Windows install:

```bash
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W)":/repo -w /repo \
  -v /repo/node_modules -v /repo/apps/api/node_modules -v /repo/apps/dashboard/node_modules \
  -v /repo/apps/redis-gateway/node_modules -v /repo/packages/api-client/node_modules \
  -e DATABASE_URL=postgres://hub:hub@localhost:5432/hub \
  oven/bun:1.4-alpine sh -c "bun install --frozen-lockfile && cd apps/api && bunx drizzle-kit generate --name <short_name>"
```

[unverified: this exact command has not been run in this repository; check that only the expected files under `apps/api/drizzle/` changed.]

## Architecture rules (API)

- **Module shape.** A module lives in `apps/api/src/modules/<name>/` with `controller.ts` (Elysia routes, `prefix`, `.use(authHub)`, `auth: true`, `body`/`response` schemas, `detail: { tags, summary }`), `schema.ts` (Zod models), `service.ts` (business logic) and `repository.ts` (Drizzle queries). Controllers stay thin. Register the controller in `apps/api/src/routes/index.ts`.
- **Elysia hook scope.** Hooks in a plugin are local to that plugin by default. A hook that must run for the routes of plugins that `.use()` it needs `{ as: "scoped" }` (see `apps/api/src/middleware/index.ts`). Without it, hooks in `authHub` silently never run for module routes.
- **Authorization.** Check access in the handler with `AuthManager.requireScope`, `AuthManager.requirePlatformAdmin` or `requireScopeOrTenantAdmin` (`modules/tenants/policy.ts`). API key scopes are listed in `apps/api/src/modules/auth/types.ts`.
- **Tenant scoping.** Every query on tenant-owned data filters by `tenantId` from the authenticated context, including lookups by id (`and(eq(table.tenantId, tenantId), eq(table.id, id))`). Never trust a tenant id from the request body.
- **Secrets at rest.** Tenant credentials (SMTP passwords, AI provider keys, service account keys) are encrypted with `SecretBox` (`libs/secrets.ts`, AES-256-GCM from `TENANT_SECRET_KEY`) and bound to their row with associated data built from tenant id and row id (`providerSecretAad`, `aiProviderSecretAad`, `serviceAccountSecretAad`). Use the same AAD helper to encrypt and decrypt. Never return secrets in responses.
- **Outbound URLs.** Any URL or host a tenant supplies (webhooks, workflow `http` steps, AI base URLs, service base URLs, SMTP hosts, Resend endpoints) goes through `libs/outbound.ts` (`assertPublicUrl`, `assertPublicHost`, `assertProviderDestination`) unless the tenant is the default tenant (`DEFAULT_TENANT_ID`), which may reach private addresses. Map `BlockedDestinationError` to a 400 or a non-retryable job error.
- **Usage.** Record metered work with `UsageMeter.record` (`modules/usage/meter.ts`). It never throws; do not wrap it in logic that assumes it can fail the request.
- **Errors.** Throw `AppError` values from `ErrorResponses` (`libs/errors.ts`); the global handler formats them and persists 5xx errors to `app_logs` when `LOG_TO_DATABASE` is on.
- **Config.** Read environment through `env` from `config/env.ts`. Only standalone scripts and bootstrap code (`db/migrate.ts`, `db/promote-admin.ts`, `libs/logger.ts`) read `process.env` directly.
- **Logging.** Use `logger` from `libs/logger.ts`; it adds request, tenant, user and job ids and redacts known credential fields.

## Dashboard rules

- Pages import UI primitives from `@/components/ui/*`, which wrap `@rinci/ui`, and building blocks from `@/components/kit`. Only those two folders import `@rinci/ui` directly; if a page needs something new, add or extend a wrapper there.
- Create and edit forms go in `FormModal` with `FormField`/`FormRow`. Destructive actions go through `useConfirm()`. Lists use `ResourceTable` with `RowAction`s. All from `@/components/kit`.
- A list's search and filters go in `TableFilters` (kit), above its `ResourceTable`: search, one dashed filter button per filter (single choice, first option means unfiltered), Reset. It follows the Rinci UI data table toolbar (ui.rin.ci, Table). Headline numbers use `StatTile`/`StatGrid`; charts use `components/kit/charts.tsx`, imported only from lazily loaded modules so recharts stays out of the main bundle.
- Tables and dense layouts respond to their container, not the viewport: use Tailwind container queries (`@container/rt` with `@2xl/rt:` variants in `resource-table.tsx`) rather than `md:`/`lg:` breakpoints, because the content width depends on the sidebar.
- Routing is hash based. Add page ids to `dashboardPageIds` in `src/paths.ts`, describe the page in `src/dashboard/routes.ts`, and render it from `renderPage()` in `src/dashboard-app.tsx`, loaded with `lazy()` so that opening one page does not download the others. Other routes (`#/sign-in`, `#/docs`, `#/invite/<id>`) are constants in `paths.ts`.
- Never hard-code the product name, logo or colours: read them from `branding` (`src/branding.ts`) so self-hosted branding works without a rebuild.
- Server state goes through TanStack Query with keys that include the session `cacheKey`.

## Testing expectations

- Add or update tests with every behaviour change, next to similar tests.
- API tests: `apps/api/tests/*.test.ts`. Import `./support/eden-env` first in tests that load the app. Mock modules with `mock.module` from `bun:test`; see `coverage-db-backed.test.ts` for the fake database pattern and `useOutboundResolverForTests` in `libs/outbound.ts` for DNS.
- Dashboard tests: `apps/dashboard/tests/`. They run in happy-dom with Testing Library (`tests/setup.ts` registers the DOM, cleans up after each test and stubs `matchMedia`). Shared helpers: `tests/pages-core/helpers.tsx`, `tests/pages-build/render-page.tsx`, `tests/logic/fetch-stub.ts`.
- Before finishing: `bun run test`, `bun run typecheck`, `bun run lint`, and `bun run build:dashboard` for dashboard changes. CI runs the same.

## Documentation expectations

- Update `docs/` in the same change when behaviour, routes, environment variables or defaults change. Index: `docs/README.md`.
- `apps/dashboard/src/docs-page.tsx` imports some docs files directly; renaming or deleting a doc there breaks the dashboard build.
- No em-dashes in UI text or docs. Plain, short sentences; no marketing language; no emojis.
- Mark anything you could not verify against the code as `[unverified: ...]`.

## Security rules

- Never commit secrets: `.env`, `.env.*` (except the `*.example` files), kubeconfigs, real `branding/` files. Example env files hold placeholders only.
- Never log API keys, passwords, tokens or decrypted secrets. Add new credential field names to `REDACT_PATHS` in `libs/logger.ts`.
- Keep tenant isolation, SecretBox and outbound checks in place when refactoring. Report suspected vulnerabilities as described in [SECURITY.md](SECURITY.md), not in public issues.

## Where to change X

| To... | Change |
| --- | --- |
| Add an API route | `modules/<name>/controller.ts` (+ `schema.ts`, `service.ts`, `repository.ts`); register new controllers in `apps/api/src/routes/index.ts`; tests in `apps/api/tests/`; document in `docs/api-reference.md`. The dashboard's typed client picks up the type through `packages/api-client`. |
| Add a dashboard page | `src/paths.ts` (`dashboardPageIds`), `src/dashboard/routes.ts` (label, group, icon), a `src/dashboard/<name>-page.tsx` component, `renderPage()` in `src/dashboard-app.tsx`; tests in `apps/dashboard/tests/`. |
| Add a service preset | `SERVICE_PRESETS` in `apps/api/src/modules/services/catalog.ts`; update the preset list in `docs/services.md`. |
| Add an environment variable | `EnvSchema` in `apps/api/src/config/env.shared.ts`; `docs/configuration.md`; `apps/api/.env.example` and, if self-hosters need it, `.env.selfhost.example` (and `compose.yaml` if Compose must pass or require it); Kubernetes config in `infra/kubernetes/hub/` if used there. |
| Add a migration | Edit `apps/api/src/db/schema.ts`, then follow [Migrations](#migrations). |
| Add a workflow step type | `modules/workflows/definition.ts`, `steps.ts`, `types.ts`; `docs/workflows.md`. |
| Add an AI provider type | `modules/ai/adapters.ts`, `routing.ts`, `AiProviderNameSchema` in `env.shared.ts`; `docs/ai-gateway.md`. |
| Change branding fields | `apps/dashboard/src/branding.ts`, `branding/branding.example.json`, `docs/branding.md`. |

## Agent skills in this repo

`skills-lock.json` pins skills installed under `.agents/skills/`: `elysiajs` (API work), `cloudflare`, `wrangler`, `workers-best-practices`, `durable-objects` (the dashboard deploys to Cloudflare Pages with `bun run deploy:dashboard`), and `design-taste-frontend`, `minimalist-ui`, `high-end-visual-design`, `redesign-existing-projects`, `full-output-enforcement` (dashboard UI). Use them when relevant; the rules in this file take precedence for this codebase.
