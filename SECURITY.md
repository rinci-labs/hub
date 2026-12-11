# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub Security Advisories:

https://github.com/rinci-labs/hub/security/advisories/new

[unverified: this link works only once private vulnerability reporting is enabled in the repository's security settings.]

Do not open a public issue, pull request or discussion for a security problem.

Please include:

- what is affected (component, route, file or commit) and how you run it (hosted at `in.rin.ci` / `hub.rin.ci`, Docker Compose, Kubernetes, local),
- steps to reproduce or a proof of concept,
- the impact you expect (for example, which tenant data an attacker could read or change).

We will acknowledge the report, keep you informed while we work on a fix, and credit you in the advisory unless you ask us not to. [unverified: response times have not been committed to.]

## Supported versions

Fixes are made on `main`. Self-hosted installs should update to the latest `main` (see the upgrade steps in [docs/self-hosting.md](docs/self-hosting.md)). There are no separately maintained release branches.

## Scope

In scope:

- The code in this repository: the API and worker (`apps/api`), the dashboard (`apps/dashboard`), `apps/redis-gateway`, `packages/api-client`, and the deployment files (`compose.yaml`, `deploy/`, `infra/`).
- The hosted instance at `https://in.rin.ci` and `https://hub.rin.ci`, within the limits below.

Examples of what we want to hear about: one tenant reading or changing another tenant's data, bypassing API key scopes or roles, authentication or session flaws, reaching private network addresses through webhooks, workflow `http` steps, AI or service base URLs (server-side request forgery), exposure of stored provider keys, and injection in any form.

Out of scope:

- Vulnerabilities in third-party services the hub calls (email providers, AI providers, Firecrawl and other services); report those to the vendor.
- Problems that need an already compromised host, database, `TENANT_SECRET_KEY` or `SERVICE_KEY`.
- Self-hosted installs that ignore the security checklist in [docs/self-hosting.md](docs/self-hosting.md).
- Rate limiting or denial of service that needs high traffic volume, missing security headers without a demonstrated impact, and reports from automated scanners without a working proof.

## What not to do

- Do not access, change or delete data that is not yours. Use your own accounts and tenants; create a second tenant to test isolation.
- Do not run load tests, denial-of-service attempts or automated scanners against the hosted instance. Run your own copy with `docker compose up` instead.
- Do not send email to people who did not agree to it, and do not use the hosted instance to send spam while testing.
- Do not disclose the issue publicly until a fix is released and we have agreed on a date.

## Secrets in this repository

The repository must not contain real secrets. If you find one (in code, history, examples or images), report it through the same private channel.
