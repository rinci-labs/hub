# Dashboard on Cloudflare Pages, API with Coolify

How the hosted Rinci Hub runs: the dashboard (`https://in.rin.ci`) is a
static site on Cloudflare Pages, and the API (`https://hub.rin.ci`) runs on
one server with [Coolify](https://coolify.io), from
`deploy/coolify.compose.yaml`. To run everything on one address without
Coolify, use [Docker Compose](self-hosting.md).

```mermaid
flowchart LR
  browser[Browser] -->|in.rin.ci| pages[Cloudflare Pages: dashboard]
  browser -->|hub.rin.ci, HTTPS| cf[Cloudflare edge]
  cf -->|Tunnel| cfd[cloudflared on the server]
  cfd -->|http, 127.0.0.1:80| proxy[Coolify's proxy]
  proxy -->|port 8080| web[web: public pages]
  web -->|/api| api[api]
  api --> pg[(postgres)]
  api --> vk[(valkey)]
  worker[worker] --> pg
  worker --> vk
  worker -->|SMTP| ses[Amazon SES]
```

`https://hub.rin.ci` itself shows only the public pages: the landing page and
the docs. Sign-in is at `https://in.rin.ci`. The `web` service serves them and
passes `/api` on to the API ([public pages only](branding.md#public-pages-only)).

The stack has six services: `web`, `postgres`, `valkey`, `migrate` (runs once per
deploy, then exits), `api` and `worker`. No port is published on the host.

## Set up the API

1. In Coolify, create a **Docker Compose Empty** resource and paste
   `deploy/coolify.compose.yaml`. For another domain, first change
   `BETTER_AUTH_URL`, `DASHBOARD_URL`, `AUTH_TRUSTED_ORIGINS` and
   `AUTH_COOKIE_DOMAIN` in the file.
2. Set the domain of the `web` service to `http://hub.rin.ci:8080`. `http`
   is on purpose: TLS ends at Cloudflare. `:8080` is the port inside the
   container, not a public port. With `https` here, Coolify's redirect from
   HTTP to HTTPS makes an endless loop behind the tunnel, unless you
   [turn it off](https://coolify.io/docs/integrations/networking/cloudflare/tunnels/all-resource).
3. In the Cloudflare Tunnel, add the hostname `hub.rin.ci` with the service
   `http://127.0.0.1:80`.
4. Fill in the [variables](#variables) and deploy. `migrate` must exit with
   code 0 and `api` must be healthy.
5. Check `https://hub.rin.ci/health`. It reports the database and Redis.
6. Create the [first admin](#first-admin) right away.

Restarting `cloudflared` cuts every site that uses the same tunnel, not
only the hub. It took about 30 seconds on the hosted server.

## Variables

Coolify lists these under **Environment Variables**, except `HUB_VERSION` and
`HUB_WEB_VERSION`: add those two there yourself to run another version.

| Variable | Default | What it does |
| --- | --- | --- |
| `HUB_VERSION` | `0.6.1` | Image tag to run. See [upgrades](#upgrades). |
| `HUB_WEB_VERSION` | `main` | Tag of the `hub-web` image with the public pages. |
| `AUTH_DISABLE_SIGNUP` | `true` | Only invited people can create an account. The first account is an exception, see [first admin](#first-admin). |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | empty | Sign-in with GitHub, off while empty. Callback URL of the OAuth app: `https://hub.rin.ci/api/identity/callback/github`. |
| `SMTP_HOST` | `email-smtp.ap-southeast-2.amazonaws.com` | SMTP server. |
| `SMTP_PORT` | `587` | `587` uses STARTTLS. |
| `SMTP_DEFAULT_USER` | a placeholder | SMTP user name. |
| `SMTP_DEFAULT_PASS` | empty | SMTP password. No email is sent while it is empty. |
| `SMTP_DEFAULT_FROM` | `no-reply@rin.ci` | Sender address. |
| `EMAIL_RATE_LIMIT_PER_SECOND` | `5` | Emails the worker sends per second. |

Any other setting from the [configuration reference](configuration.md), such
as Google sign-in or a platform AI key, needs its own line under `x-env` in
the Compose file.

### Secrets

Coolify generates a value for each name that starts with `SERVICE_PASSWORD_64_`
([magic variables](https://coolify.io/docs/applications/builds/docker-compose#generated-stack-values)):
64 characters without symbols, made once and kept between deploys.

| Coolify variable | Used as |
| --- | --- |
| `SERVICE_PASSWORD_64_POSTGRES` | Postgres password. Applied only when the volume is first created. |
| `SERVICE_PASSWORD_64_HUBKEY` | `SERVICE_KEY`. Whoever holds it is a platform admin. |
| `SERVICE_PASSWORD_64_AUTH` | `BETTER_AUTH_SECRET`. A new value signs everyone out. |
| `SERVICE_PASSWORD_64_TENANT` | `TENANT_SECRET_KEY`. A new value makes stored provider keys unreadable. |

Keep a copy of the last one outside the server. To move an existing database
here, set it to the old `TENANT_SECRET_KEY` before the first start.

### Two subdomains

The dashboard and the API are on different subdomains, so the API must know
both addresses: `BETTER_AUTH_URL` is the API, `DASHBOARD_URL` is used in links
in emails, `AUTH_TRUSTED_ORIGINS` lets the dashboard call the API with cookies,
and `AUTH_COOKIE_DOMAIN` (`rin.ci`) shares the sign-in cookie.

## First admin

The API is public from its first start, so `AUTH_FIRST_USER_ADMIN` is `false`:
no account becomes admin by itself. While there is no account at all, anyone
can create the first one, even with `AUTH_DISABLE_SIGNUP=true`. After that,
sign-up is closed. Create yours right after the first deploy:

1. Open `https://in.rin.ci/#/sign-in` and create the account.
2. Open the link in the verification email. Without working SMTP, mark the
   address as verified in the terminal of the `postgres` container instead:

   ```bash
   psql -U hub -d hub -c "update users set email_verified = true where email = 'you@example.com';"
   ```

3. Make it admin, in the terminal of the `api` container:

   ```bash
   bun run src/db/promote-admin.ts you@example.com
   ```

If someone else was first, their account is not an admin and cannot sign in
before its email is verified. Set `AUTH_DISABLE_SIGNUP=false` until you have an
account of your own.

## Email with Amazon SES

- `SMTP_HOST` is the endpoint of one region:
  `email-smtp.<region>.amazonaws.com`. The verified domain, the credentials and
  the sandbox status belong to that region.
- Create [SMTP credentials](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html)
  in the SES console. They are not your AWS access key and secret.
- Verify the domain of `SMTP_DEFAULT_FROM` in SES. The user name is not an
  email address, so `SMTP_DEFAULT_FROM` must be a full address.
- New accounts are in the
  [sandbox](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html):
  200 emails a day, one per second, and only to verified addresses. Set
  `EMAIL_RATE_LIMIT_PER_SECOND=1` and request production access.

While `SMTP_DEFAULT_PASS` is empty, each email fails with "No SMTP accounts
configured" after three attempts. It is not sent later by itself: resend it
from **Email events** once SMTP works, or ask for a new verification link on
the sign-in page.

## Backups

- **Postgres.** Coolify detects the database in the stack. Add a schedule on
  its **Backups** page and send the copies to S3 storage; by default they stay
  on the same server. See [Coolify's guide](https://coolify.io/docs/databases/backups).
- **Secrets.** Without the same `TENANT_SECRET_KEY`, a restored database cannot
  decrypt stored provider keys.
- **Valkey.** The `hub-valkey` volume holds queued jobs and task schedules.
  Coolify does not schedule backups for it. What is lost without it is listed
  in [self-hosting](self-hosting.md#backups-and-restore).

## Upgrades

1. Read the release notes and back up Postgres. Migrations only go forward.
2. Set `HUB_VERSION` to the new release.
3. Choose **Restart > Pull latest and restart**. `migrate` runs first; `api`
   and `worker` start only if it succeeds.

To go back, set the previous version, and restore the backup first if the newer
one ran a migration.

When the Compose file in the repository changes, paste it again with **Edit
Compose File**.

### Deploy from GitHub Actions (optional)

After "Release images" succeeds on `main` or on a version tag, the "Deploy API"
workflow (`.github/workflows/deploy-api.yaml`) calls Coolify's
[deploy webhook](https://coolify.io/docs/core/automation/deploy-webhooks).
Coolify then pulls the images again. This only changes what runs if
`HUB_VERSION` is a tag that moves, such as `0.6` (patches), `latest` (releases)
or `main` (every merge).

Set two secrets on the repository or its `production` environment. Without the
first, the workflow does nothing.

| Secret | Value |
| --- | --- |
| `COOLIFY_DEPLOY_WEBHOOK` | **Webhooks > Deploy Webhook** of the service. |
| `COOLIFY_TOKEN` | An API token with only the `deploy` permission. |

GitHub must be able to reach Coolify's address. A successful run means that
Coolify accepted the request, not that the new containers are healthy.

## The dashboard on Cloudflare Pages

- Manual deploy: `bun run deploy:dashboard` builds and runs
  `wrangler pages deploy dist`. Wrangler needs a Cloudflare login and the Pages
  project name [unverified: the project name is not in the repository].
- Git-connected build: `bun run build:cloudflare` builds into
  `apps/dashboard/dist` [unverified: the Pages project's build settings are not
  in the repository].
- A production build calls `https://hub.rin.ci`. Set `VITE_API_BASE_URL` in the
  build environment for any other API.
- `apps/dashboard/public/_headers` sets security headers and caches built files
  for a year (their names change with their content). `_redirects` serves
  `index.html` for every path.

While the API does not answer, the landing page and the docs still work. The
sign-in page and the dashboard say that the API is not answering and try again
every 10 seconds.
