# Development

How to run Rinci Hub from source, test it, change the database schema and
add code that fits the existing layout. For how the parts fit together, read
[architecture](architecture.md) first. How to propose a change is in
[CONTRIBUTING.md](../CONTRIBUTING.md); rules for AI coding agents are in
[AGENTS.md](../AGENTS.md).

## Requirements

| Tool | Version | Why |
| --- | --- | --- |
| [Bun](https://bun.sh) | 1.4 (the repository pins `bun@1.4.4` in `package.json`; CI and the Docker images use 1.4) | Runtime, package manager, test runner |
| Docker | any recent version | Postgres, Valkey and Mailpit for local development; Linux container for migrations on Windows |
| git | | |

On Windows, the shell for these commands is Git Bash.

## Repository layout

| Path | What it is |
| --- | --- |
| `apps/api` | API and worker (Bun, Elysia, Drizzle, BullMQ, Better Auth). |
| `apps/api/src/modules/<name>` | One folder per API area: `ai`, `auth`, `dashboard`, `email`, `services`, `tasks`, `tenants`, `usage`, `workflows`. |
| `apps/api/src/libs` | Shared helpers: auth, context, errors, logger, outbound checks, queues, rate limits, Redis, secrets. |
| `apps/api/src/infra` | Worker entry and job processors. |
| `apps/api/src/db` | Drizzle schema, client, `migrate.ts`, `promote-admin.ts`. |
| `apps/api/drizzle` | Generated SQL migrations and snapshots. |
| `apps/api/tests` | API tests. |
| `apps/dashboard` | Vite + React dashboard, landing page and docs pages. |
| `apps/dashboard/tests` | Dashboard tests. |
| `apps/redis-gateway` | Standalone Redis HTTP gateway (not used by the API). |
| `packages/api-client` | Typed Eden client over the API's `App` type. |
| `docs` | These guides. |
| `deploy`, `compose*.yaml`, `branding` | Self-hosting. |
| `infra`, `.github/workflows` | Kubernetes, Flux, CI and deploy. |

## Local setup

### 1. Install dependencies

```bash
bun install
```

This installs every workspace (`apps/*`, `packages/*`) from `bun.lock`.

### 2. Start Postgres, Valkey and Mailpit

`compose.yaml` does not publish the database ports, so run the backing
services with plain Docker:

```bash
docker run -d --name hub-postgres -p 5432:5432 \
  -e POSTGRES_USER=hub -e POSTGRES_PASSWORD=password -e POSTGRES_DB=hub \
  postgres:17-alpine
docker run -d --name hub-valkey -p 6379:6379 valkey/valkey:8-alpine
docker run -d --name hub-mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit
```

Mailpit catches every email; its inbox is `http://localhost:8025`. Any other
Redis-protocol server (Redis, Dragonfly) works in place of Valkey.

[unverified: these three commands were not run in this session.]

### 3. Create the env files

```bash
cp apps/api/.env.example apps/api/.env.local
```

The API loads `apps/api/.env.local`, then `apps/api/.env`, from its working
directory. Variables already set in your shell win. Change at least these
values in `apps/api/.env.local`:

```bash
SERVICE_KEY=<openssl rand -hex 32>
DATABASE_URL=postgres://hub:password@localhost:5432/hub
REDIS_URL=redis://localhost:6379
TENANT_SECRET_KEY=<openssl rand -hex 32>

# Mailpit
SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_DEFAULT_USER=hub@example.com
SMTP_DEFAULT_PASS=anything
SMTP_DEFAULT_FROM=hub@example.com
SMTP_RYU_PASS=
EMAIL_PROVIDER_ORDER=smtp
```

`BETTER_AUTH_SECRET` may stay empty while `NODE_ENV=development`. Every
variable is described in [configuration](configuration.md).

The dashboard needs no env file in development: the dev server calls the API
at `http://localhost:3000`. To point it elsewhere, create
`apps/dashboard/.env.local` with `VITE_API_BASE_URL=...`. The
`VITE_API_BASE_URL` line in `apps/api/.env.example` is not read by anything.

### 4. Apply the migrations

```bash
bun run db:migrate
```

This runs `drizzle-kit migrate` in `apps/api`. Deployments use
`bun run src/db/migrate.ts` instead, which adds an advisory lock and the
legacy schedule conversion; you can run that locally too
(`cd apps/api && bun run src/db/migrate.ts`).

You do not need `db:generate` here: the migrations are already in
`apps/api/drizzle/`. Generate only after changing the schema
([Migrations](#migrations)).

### 5. Run the API, worker and dashboard

```bash
bun run dev             # API on :3000 and the worker, both with --watch
bun run dev:dashboard   # Vite on 127.0.0.1:5173
```

Run them separately with `bun run --cwd apps/api dev` and
`bun run --cwd apps/api dev:worker`.

Open the dashboard at `http://localhost:5173` so the page and the API
(`localhost:3000`) are on the same site and the session cookie is sent
[unverified: with `http://127.0.0.1:5173` the API cookie on `localhost`
counts as cross-site and the browser may not send it]. Sign up, then open
the verification link in Mailpit.

### 6. Make yourself platform admin

On an empty database, the first account you create in the dashboard
becomes platform admin and owner of the `default` tenant (unless
`AUTH_FIRST_USER_ADMIN=false`). On a database that already has accounts,
promote yours with:

```bash
cd apps/api
bun run src/db/promote-admin.ts you@example.com
```

The script reads `DATABASE_URL` from the environment. If Bun does not pick
it up from `.env.local` in that directory, prefix the command:
`DATABASE_URL=postgres://hub:password@localhost:5432/hub bun run src/db/promote-admin.ts you@example.com`
[unverified: relies on Bun loading `.env.local` automatically].

### Useful URLs

| URL | What |
| --- | --- |
| `http://localhost:3000/health` | API health with Postgres and Redis checks |
| `http://localhost:3000/openapi` | Interactive API reference |
| `http://localhost:5173` | Dashboard |
| `http://localhost:5173/#/docs` | In-app docs |
| `http://localhost:8025` | Mailpit inbox |

## Commands

Run from the repository root.

| Task | Command |
| --- | --- |
| All tests (API, then dashboard) | `bun run test` |
| API tests | `bun run test:api` |
| Dashboard tests | `bun run test:dashboard` |
| One API test file | `bun run --cwd apps/api test tests/services-proxy.test.ts` |
| Typecheck API, dashboard and dashboard tests | `bun run typecheck` |
| Typecheck the Redis gateway | `bun run --cwd apps/redis-gateway typecheck` |
| Lint (oxlint over API and dashboard sources and tests) | `bun run lint` |
| Build the dashboard (`tsc` then `vite build` into `apps/dashboard/dist`) | `bun run build:dashboard` |
| API typecheck, then dashboard build | `bun run build:all` |
| Browse the database | `bun run db:studio` |

Do not run `bun test` from the repository root. It would pick up the
dashboard tests without their preload file.

CI (`.github/workflows/ci.yml`) runs typecheck, lint and tests for the API,
and typecheck, lint, tests and the build for the dashboard, on every pull
request and every push to `main`.

## Tests

Both apps use Bun's built-in test runner (`bun test`).

### API (`apps/api/tests`)

- Tests import `./support/eden-env` first when they load the app. It sets
  `SERVICE_KEY` before the server is built, because the server reads its
  config at import time.
- No Postgres or Redis is needed. Database code runs against a fake
  `postgres-js` client that captures queries and returns canned rows
  (`coverage-db-backed.test.ts`). Redis, Better Auth and DNS are replaced
  through test hooks: `useRedisClientForTests`, `useAuthForTests`,
  `useOutboundResolverForTests`.
- Modules are replaced with `mock.module` from `bun:test`.
- The config loader reads `apps/api/.env.local` when a test first touches the
  config. If tests behave differently on your machine than in CI, check
  that file.

### Dashboard (`apps/dashboard/tests`)

`apps/dashboard/bunfig.toml` preloads `tests/setup.ts` before every test
file:

```toml
[test]
preload = ["./tests/setup.ts"]
```

`tests/setup.ts`:

- registers a browser-like DOM with happy-dom (`GlobalRegistrator`) at
  `http://localhost:5173/`;
- after each test, unmounts React trees (Testing Library `cleanup`), clears
  `localStorage` and `sessionStorage`, and resets `location.hash`;
- stubs `window.matchMedia` (desktop width, so modals stay modals) and
  `ResizeObserver`, which happy-dom lacks;
- adds a Bun plugin that loads `*.md?raw` imports as strings, the way Vite
  does, so the docs page can be tested.

Test folders: `components/` (UI kit), `logic/` (API client, branding,
session, paths, docs), `pages-core/` (landing, auth, dashboard shell,
tenant, routing) and `pages-build/` (AI, services, workflows pages).
Shared helpers: `tests/pages-core/helpers.tsx`,
`tests/pages-build/render-page.tsx`, `tests/logic/fetch-stub.ts`.
`tests/tsconfig.json` typechecks the tests with Bun's types.

## Migrations

The schema is `apps/api/src/db/schema.ts`. Migrations are SQL files
generated by drizzle-kit into `apps/api/drizzle/`, with snapshots and a
journal in `apps/api/drizzle/meta/`.

1. Change `apps/api/src/db/schema.ts`.
2. Generate the migration:

   ```bash
   cd apps/api && bunx drizzle-kit generate --name <short_name>
   ```

   `bun run db:generate` does the same with a random name.
   `drizzle.config.ts` validates `DATABASE_URL` even though generating does
   not connect, so it must be set (from `.env.local` or the shell).
3. Read the generated SQL. Commit it with `meta/_journal.json` and the new
   snapshot.
4. Apply it locally with `bun run db:migrate`.

Rules:

- Never edit a migration that has been released. Add a new one.
- Migrations only go forward; there are no down migrations. Write them so
  the previous release keeps working while a deploy rolls out, because
  `migrate` runs before the new API and worker start, while old pods may
  still be serving.
- `bun run db:push` writes the schema straight to a database without a
  migration. Use it only on throwaway databases.

### Generating on Windows

On Windows, generate migrations inside a Linux container rather than with
the Windows install [unverified: the repository does not record why]. The
anonymous volumes keep the container's Linux `node_modules` away from your
Windows ones:

```bash
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W)":/repo -w /repo \
  -v /repo/node_modules -v /repo/apps/api/node_modules -v /repo/apps/dashboard/node_modules \
  -v /repo/apps/redis-gateway/node_modules -v /repo/packages/api-client/node_modules \
  -e DATABASE_URL=postgres://hub:hub@localhost:5432/hub \
  oven/bun:1.4-alpine sh -c "bun install --frozen-lockfile && cd apps/api && bunx drizzle-kit generate --name <short_name>"
```

Run it from the repository root. Afterwards, check that only the expected
files under `apps/api/drizzle/` changed. [unverified: this command was not
run in this session.]

## Code layout conventions (API)

Each module in `apps/api/src/modules/<name>/` has the same parts:

| File | Holds | Rules |
| --- | --- | --- |
| `controller.ts` | Elysia routes | `new Elysia({ prefix: "/<name>" }).use(authHub)`. Each route sets `auth: true`, Zod `body`/`query`/`params`, a `response` map per status, and `detail: { tags, summary }` for OpenAPI. Check access first (`AuthManager.requireScope`, `requirePlatformAdmin`, `requireScopeOrTenantAdmin`). Keep handlers thin. |
| `schema.ts` | Zod models and their inferred types | One exported object of schemas (for example `TenantModel`) and a matching type. |
| `service.ts` | Business rules | Tenant policy, quotas (`TenantQuota`), encryption (`getSecretBox` with the module's AAD helper), queueing, metering (`UsageMeter.record`). Throws `ErrorResponses.*`. |
| `repository.ts` | Drizzle queries | Every query on tenant data filters by the tenant id from the auth context, including lookups by id. Never take a tenant id from the request body. |
| `types.ts` | Shared types | Optional. |

Other modules add helpers next to these (`routing.ts`, `adapters.ts`,
`policy.ts`, `quota.ts`, `engine.ts`, `catalog.ts`, `proxy.ts`). Shared code
goes in `apps/api/src/libs`.

Cross-cutting rules:

- Read configuration through `env` from `apps/api/src/config/env.ts`. Add new
  variables to `EnvSchema` in `env.shared.ts`.
- Log with `logger` from `libs/logger.ts`. It adds request, tenant and job
  ids. Add any new credential field name to `REDACT_PATHS`.
- Throw `AppError` values from `ErrorResponses` (`libs/errors.ts`). The
  global handler formats them.
- Tenant-supplied URLs and hosts go through `libs/outbound.ts` unless the
  tenant is the default tenant.
- Elysia hooks in a plugin are local unless they use `{ as: "scoped" }`
  (see `apps/api/src/middleware/index.ts`).

## Adding a module

1. Create `apps/api/src/modules/<name>/` with `controller.ts`, `schema.ts`,
   `service.ts` and `repository.ts`.
2. If it needs tables, add them to `apps/api/src/db/schema.ts` with a
   `tenantId` column that references `tenants.id`, and generate a migration.
3. If API keys need a new permission, add the scope to `AUTH_SCOPES` in
   `apps/api/src/modules/auth/types.ts`.
4. If it stores credentials, encrypt them with `SecretBox` and an AAD helper
   of the form `<type>:<tenantId>:<rowId>`, and never return them.
5. If it does background work, add a queue name to
   `apps/api/src/libs/queue-names.ts` (with braces), a getter in
   `libs/queue.ts`, a processor in `apps/api/src/infra/`, and an entry in the
   `QUEUES` list in `infra/worker.ts`.
6. If it does metered work, call `UsageMeter.record` with a `kind`. A new
   kind needs a value in the `usage_kind` enum (a migration) and in the
   usage controller's schema.
7. Register the controller in `apps/api/src/routes/index.ts`. The dashboard
   client picks up the new routes through the `App` type
   (`apps/api/src/app.ts`, `packages/api-client`).
8. Add tests in `apps/api/tests/`.
9. For a dashboard page: add the id to `dashboardPageIds` in
   `apps/dashboard/src/paths.ts`, describe it in
   `apps/dashboard/src/dashboard/routes.ts`, add a component in
   `apps/dashboard/src/dashboard/`, render it from `renderPage()` in
   `apps/dashboard/src/dashboard-app.tsx`, and add tests in
   `apps/dashboard/tests/`.
10. Document it in `docs/`, and new variables in
    [configuration](configuration.md).

## Dashboard conventions

- UI primitives come from `@/components/ui/*`, which wrap `@rinci/ui`.
  App building blocks (`FormModal`, `FormField`, `ResourceTable`,
  `SectionCard`, `useConfirm`) come from `@/components/kit`.
- Server state goes through TanStack Query.
- Never hard-code the product name, logo or colours. Read them from
  `branding` (`src/branding.ts`) so self-hosted branding works.
- `src/docs-page.tsx` imports some files from `docs/` directly. Renaming or
  deleting one of them breaks the dashboard build.

## Releasing

Releases are Git tags on `main`. Pushing one makes "Release images"
(`.github/workflows/release.yml`) publish both images for `linux/amd64` and
`linux/arm64`:

```bash
git switch main && git pull
git tag -a v1.2.3 -m "Rinci Hub 1.2.3"
git push origin v1.2.3
```

| Tag | Images published |
| --- | --- |
| `v1.2.3` | `:1.2.3`, `:1.2`, `:latest` |
| `v1.2.3-rc.1` | `:1.2.3-rc.1` only (pre-releases never move `latest`) |
| push to `main` | `:main`, `:sha-<commit>` |
| pull request | built for `linux/amd64` only, not pushed |

Every published image has an SBOM, a build provenance and a GitHub artifact
attestation (`gh attestation verify oci://ghcr.io/rinci-labs/hub-api:1.2.3
--owner rinci-labs`). After the first push of a new package, set its
visibility to Public in the organization's package settings so self-hosters
can pull it without logging in.

Write release notes on the GitHub release for the tag: what changed, any
migration, and anything self-hosters must change in `.env`.

## Commits and pull requests

The process is in [CONTRIBUTING.md](../CONTRIBUTING.md) and the pull
request template in `.github/pull_request_template.md`. In short:

- Branch from `main`. Keep one change per pull request, and keep refactors
  apart from behaviour changes.
- The commit subject says what changed; the body says why.
- Add or update tests next to the change, update `docs/` when behaviour,
  routes, variables or defaults change, and include the migration when the
  schema changes.
- Before pushing: `bun run test`, `bun run typecheck`, `bun run lint`, and
  `bun run build:dashboard` for dashboard changes.
- Never commit secrets, real `.env` files or your `branding/` files.
- You must be able to explain every line you submit.

Merging to `main` matters beyond CI: it publishes the `:main` images and, when
the deploy webhook is set up, asks the hosted server to pull its images again
([Deploy from GitHub Actions](deployment-coolify.md#deploy-from-github-actions-optional)).

The project is licensed AGPL-3.0-only; contributions are accepted under the
same licence.
