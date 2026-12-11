# Monorepo Restructure — Design

Date: 2026-05-31
Status: Approved (awaiting spec review)

## Problem

Two issues, addressed together:

1. **CORS 404.** Dashboard (Vite, `127.0.0.1`) calls API (`localhost:8080`) cross-origin. Browser fires preflight `OPTIONS /api/auth/login`. No CORS plugin and no `OPTIONS` handler exist, so the request falls through to `notFound()` → `404 Route not found`. The route itself (`POST /api/auth/login`) is correctly mounted; CORS is the cause.

2. **Half-migrated monorepo.** Root `package.json` already declares `workspaces: ["apps/*", "packages/*"]` and `apps/dashboard` + `packages/api-client` exist, but the backend still lives at root `src/` with its deps in the root `package.json`. The root is simultaneously the workspace root AND the backend package. Goal: all apps under `apps/`, all reusables under `packages/`, root becomes a pure workspace root.

## Target Layout

```
hub/                          # workspace root — NO backend src
  package.json                # workspaces + orchestration scripts + concurrently
  bun.lock
  apps/
    api/                      # all of root src/ moves here  (@rinci/hub-api)
      src/
      tests/
      drizzle/                # migrations
      drizzle.config.ts
      drizzle.d1.config.ts
      wrangler.jsonc
      tsconfig.json
      package.json            # backend deps + scripts; exports App type
      .env.local / .env.example / .env.local.example / .dev.vars
    dashboard/                # exists, unchanged (@rinci/hub-dashboard)
  packages/
    api-client/               # exists (@rinci/api-client); imports App via workspace dep
```

## Decisions

- **Backend package name:** `@rinci/hub-api` (mirrors `@rinci/hub-dashboard`). Root package keeps name `@rinci/hub`.
- **Worker:** stays inside `apps/api` — one package, two entrypoints (`src/index.ts` API, `src/infra/worker.ts` worker). No separate `apps/worker`.
- **Package extraction scope:** minimal. Only the existing `api-client` lives in `packages/`. Backend keeps `libs/`, `config/`, `db/` internal. No new shared packages.
- **Type sharing (Approach A):** `apps/api/package.json` adds an `exports` entry exposing the `App` type from `src/app.ts`. `packages/api-client` adds `"@rinci/hub-api": "workspace:*"` and changes
  `import type { App } from "../../../src/app"` → `import type { App } from "@rinci/hub-api"`.
  Rejected Approach B (repoint relative path to `../../../apps/api/src/app`) — brittle, crosses package boundary.
- **CORS:** add `@elysiajs/cors` to `apps/api`, wire into `createServer` before the `/api` route group.

## Migration Steps

1. **Move files (`git mv` to preserve history)** into `apps/api/`:
   `src/`, `tests/`, `drizzle/`, `drizzle.config.ts`, `drizzle.d1.config.ts`, `wrangler.jsonc`, `tsconfig.json`, and env files (`.env.local`, `.env.example`, `.env.local.example`, `.dev.vars`).
   Paths inside `wrangler.jsonc` (`main: "src/index.ts"`, `migrations_dir: "drizzle/d1"`) and `drizzle.config.ts` (`./src/...`, `./drizzle`) are relative to their own dir → no content edits needed. Tests import `../src/...` → still correct since both move together.

2. **Split `package.json`:**
   - `apps/api/package.json`: name `@rinci/hub-api`, `type: module`, `private: true`. Holds backend `dependencies` (elysia, @elysiajs/openapi, @elysiajs/cors, drizzle-orm, bullmq, ioredis, nodemailer, pino, postgres, ky, zod, zod-to-json-schema) and backend `devDependencies` (@cloudflare/workers-types, @elysia/eden, drizzle-kit, oxlint, pino-pretty, wrangler, typescript, @types/*). Scripts: `dev`, `dev:worker`, `build`, `deploy`, `db:generate|migrate|push|studio`, `test`, `typecheck`, `lint`. Add package-root `exports` (api-client imports `from "@rinci/hub-api"`):
     ```json
     "exports": { ".": { "types": "./src/app.ts", "default": "./src/app.ts" } }
     ```
   - Root `package.json`: keep `name: @rinci/hub`, `private`, `workspaces`. Keep only `concurrently` as a devDep. Strip backend deps.

3. **Root orchestration scripts** delegate via `bun --cwd apps/api run <script>`:
   - `dev` → `concurrently "bun --cwd apps/api run dev" "bun --cwd apps/api run dev:worker"`
   - `dev:dashboard` → `bun --cwd apps/dashboard run dev` (already)
   - `build:all`, `deploy`, `db:*`, `test`, `typecheck` → delegate to `apps/api`
   - dashboard build/deploy scripts unchanged

4. **api-client:** add `"@rinci/hub-api": "workspace:*"` dep; update the `App` import (Approach A).

5. **CORS fix in `apps/api/src/core/server.ts`:**
   ```ts
   import { cors } from "@elysiajs/cors";
   // inside createServer, on the Elysia chain before .group("/api", ...)
   .use(cors({
     origin: ["http://127.0.0.1:5173", "http://localhost:5173"],
     credentials: true,
   }))
   ```
   Confirm the dashboard's actual dev origin/port and align the allowlist.

6. **Relink + verify:**
   - `bun install` (root) → relinks workspaces
   - `bun --cwd apps/api run typecheck`
   - `bun --cwd apps/api run test`
   - dashboard typecheck/build still resolves `@rinci/api-client` → `@rinci/hub-api` types
   - `bun dev` boots API + worker; dashboard login POST succeeds (no 404, no CORS error)

## Out of Scope

- Extracting `libs`/`config`/`db` into separate packages.
- Separate worker app/deploy.
- Renaming `@rinci/api-client`.
- Any feature/behavior change beyond the CORS handler.

## Risks

- **Env file resolution:** drizzle-kit and wrangler run with cwd = `apps/api`; `env-loader` / `loadEnvFiles()` must find env files there. Verify after move.
- **bun.lock at root** covers all workspaces — single install. Watch for stale links; re-run `bun install` if resolution fails.
- **CORS origin list** must match real dashboard port; mismatch = 404/blocked persists.
