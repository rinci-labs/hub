# Contributing to Rinci Hub

Thanks for helping. This file covers how to propose a change. Setup, commands and conventions are in [docs/development.md](docs/development.md) and [AGENTS.md](AGENTS.md).

## Before you start

- **Bugs**: open an issue with the bug report template. Include the version or commit, how you run the hub (hosted, Compose, Kubernetes, local dev) and the steps to reproduce.
- **Features**: open an issue with the feature request template first, so we can agree on the approach before you write code.
- **Security problems**: do not open an issue. Follow [SECURITY.md](SECURITY.md).
- Small fixes (typos, docs, obvious bugs) can go straight to a pull request.

## Making a change

1. Fork `rinci-labs/hub` and create a branch from `main`.
2. Install with `bun install` (Bun 1.4).
3. Make the change. Follow the rules in [AGENTS.md](AGENTS.md): module layout, tenant scoping, secret handling, outbound URL checks, dashboard components.
4. Add or update tests next to the code you changed (`apps/api/tests/`, `apps/dashboard/tests/`).
5. Update `docs/` when behaviour, routes, environment variables or defaults change.
6. If you changed `apps/api/src/db/schema.ts`, include the generated migration (see [AGENTS.md](AGENTS.md#migrations)).
7. Run the checks below. CI (`.github/workflows/ci.yml`) runs the same checks on every pull request:

   ```bash
   bun run test
   bun run typecheck
   bun run lint
   bun run build:dashboard
   ```

8. Open a pull request and fill in the template.

## Pull requests

- Keep each pull request to one change. Split refactors from behaviour changes.
- Explain why the change is needed, not only what it does. Commit messages follow the same rule: the subject says what, the body says why.
- You must be able to explain every line you submit, including code written with AI tools.
- Never include secrets, real `.env` files, customer data or real branding files.
- UI text and docs: plain sentences, no em-dashes, no emojis.

## Licence

Rinci Hub is licensed under AGPL-3.0-only ([LICENSE](LICENSE)). Contributions are accepted under the same licence.

## Conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
