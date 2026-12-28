# Self-hosting Rinci Hub

Run the whole hub on one machine with Docker Compose: the dashboard, the
API, the background worker, Postgres and Valkey, behind Caddy on one URL.
The files involved are `compose.yaml`, `compose.tls.yaml`,
`.env.selfhost.example`, `deploy/Caddyfile` and the Dockerfiles in
`apps/api` and `apps/dashboard`.

Every setting is listed in the [configuration reference](configuration.md).
For the dashboard on Cloudflare Pages and the API with Coolify, see
[Cloudflare Pages and Coolify](deployment-coolify.md); for Kubernetes, see
[Kubernetes deployment](deployment-kubernetes.md). Facts
this page could not confirm from the repository are marked
`[unverified: ...]`.

## What you get

| Service | Image | What it does |
| --- | --- | --- |
| `postgres` | `postgres:17-alpine` | Database `hub`, user `hub`. Data in the `postgres-data` volume. |
| `valkey` | `valkey/valkey:8-alpine` | Queues, schedules, rate-limit counters and the email routing setting. Append-only file (AOF) persistence in the `valkey-data` volume. Valkey speaks the Redis protocol. |
| `migrate` | `ghcr.io/rinci-labs/hub-api` (from `apps/api/Dockerfile`) | Runs once: applies database migrations and converts legacy queue schedules, then exits. `api` and `worker` start only if it succeeds. |
| `api` | `ghcr.io/rinci-labs/hub-api` | The HTTP API on port 3000 inside the Compose network. Health-checked on `/live` every 10 s. |
| `worker` | `ghcr.io/rinci-labs/hub-api` | Background jobs: email delivery, tasks and webhooks, workflow runs. |
| `web` | `ghcr.io/rinci-labs/hub-web` (from `apps/dashboard/Dockerfile`) | Caddy. Serves the dashboard at `/`, your branding at `/branding/`, and proxies `/api/*`, `/health`, `/live`, `/openapi` and `/openapi/*` to the API. Starts after `api` is healthy. |
| `mailpit` | `axllent/mailpit:latest` | Optional (`--profile mail-test`). Catches every email the hub sends; inbox at `http://localhost:8025`. |
| `cloudflared` | `cloudflare/cloudflared:2026.12.0` | Optional (`--profile tunnel`). Cloudflare Tunnel connector: publishes the hub through Cloudflare without open ports. Reads the token the Cloudflare wizard writes to the `cloudflared-token` volume. See [Cloudflare setup](#cloudflare-setup-optional). |

Only `web` (and `mailpit`, when enabled) publish ports on the host.
`cloudflared` makes outbound connections only.

### Images

The hub's two images are built by the repository's "Release images"
workflow and published to GitHub's container registry:

| Tag | Meaning |
| --- | --- |
| `1.2.3`, `1.2` | A release, and the newest patch of a minor version. |
| `latest` | The newest release (never a pre-release). Compose's default. |
| `main` | The newest commit on `main`. Not a release; for testing. |
| `sha-1a2b3c4` | One exact commit. |

Each published image is built for `linux/amd64` and `linux/arm64`, and comes
with a software bill of materials (SBOM) and a signed build provenance. To
check that an image was built from this repository before you run it:

```bash
gh attestation verify oci://ghcr.io/rinci-labs/hub-api:latest --owner rinci-labs
gh attestation verify oci://ghcr.io/rinci-labs/hub-web:latest --owner rinci-labs
```

`hub-api` holds a bundle of the API built with `bun build`, plus the SQL
migrations, on top of the Bun base image. It has no `node_modules`, so an
upgrade downloads one layer of about 11 MB [unverified: size measured on a
local build of 0.3.x; it grows with the code]. The commands
`bun run src/index.ts`, `src/infra/worker.ts`, `src/db/migrate.ts` and
`src/db/promote-admin.ts` still work inside the image: small files at those
paths start the bundle (`apps/api/docker/`).

Pin a release in `.env` (`HUB_VERSION=1.2.3`) so an upgrade happens only
when you change it. If an image cannot be pulled (for example before the
first release, or offline), Compose builds it from your checkout instead;
`--build` always builds from source.

The containers run without Linux capabilities and cannot gain privileges
(`no-new-privileges`); the API image runs as a non-root user. Caddy, in
`web`, keeps only the right to bind ports 80 and 443.
Postgres and Valkey are reachable only inside the Compose network.

One address, `PUBLIC_URL`, serves both the dashboard and the API. The
dashboard image is built with `VITE_API_BASE_URL=same-origin`, so it calls
the API on its own origin through Caddy, and Compose derives the sign-in
settings from `PUBLIC_URL`. There is no CORS or cookie-domain setup.

## Requirements

- Docker with Compose v2 (`docker compose`, not `docker-compose`).
- `git` and `openssl`.
- An SMTP server the hub can send through. Sign-up, password reset and
  invitations need email. To try the hub out, use Mailpit instead.
- For public HTTPS: a domain whose DNS you control, and ports 80 and 443
  reachable from the internet.
- Memory: the Kubernetes manifests limit the API and the worker to 512 MiB
  each. Plan about 1.5 GB of free RAM for all containers [unverified:
  estimate, not measured].

## Quick start (about 10 minutes)

**1. Get the code and the settings file.**

```bash
git clone https://github.com/rinci-labs/hub.git hub && cd hub
cp .env.selfhost.example .env
```

**2. Generate four secrets** and paste them into `.env`:

```bash
openssl rand -hex 32   # POSTGRES_PASSWORD
openssl rand -hex 32   # SERVICE_KEY
openssl rand -hex 32   # BETTER_AUTH_SECRET
openssl rand -hex 32   # TENANT_SECRET_KEY
```

Use hex values. `POSTGRES_PASSWORD` goes into a connection URL, where
characters such as `/`, `@` or `+` would need escaping.

**3. Choose how email is sent.** To catch all mail locally with Mailpit:

```bash
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_DEFAULT_USER=hub@example.com
SMTP_DEFAULT_FROM=hub@example.com
SMTP_DEFAULT_PASS=anything
```

Mailpit ignores the password, but Compose requires a value. The sender must
be a full address with a dotted domain: `hello@localhost` is rejected. For a
real server, see [Email](#email).

**4. Start the stack.**

```bash
docker compose --profile mail-test up -d   # with Mailpit
docker compose up -d                       # without Mailpit
```

Compose pulls the published images; if it has to build them instead, the
first start takes a few minutes. `docker compose ps` should show
`migrate` exited with code 0, `api` healthy, and `worker` and `web` running.

**5. Create the admin account.** Do this right away, before anyone else can
reach the site. Open `http://localhost:8080`. On a fresh install the site
asks you to create the admin account. Enter your name, email and a password
(10 characters or more). This first account becomes the platform admin and
its email counts as verified, so it needs no verification email. See
[First admin](#first-admin).

**6. Review the sign-in settings** in the dashboard (Settings > Sign-in):
close sign-up, limit email domains, or turn on Turnstile. See
[Sign-in settings](#sign-in-settings).

## Public deployment with HTTPS

Caddy obtains and renews the TLS certificate itself.

1. Create a DNS `A` (and, if you use IPv6, `AAAA`) record for
   `hub.example.com` pointing at the host. Open ports 80 and 443.
2. In `.env`:

   ```bash
   SITE_ADDRESS=hub.example.com
   PUBLIC_URL=https://hub.example.com
   ```

3. Start with the TLS override, which publishes ports 80, 443 and 443/udp:

   ```bash
   docker compose -f compose.yaml -f compose.tls.yaml up -d
   ```

Every later `docker compose` command needs the same two `-f` flags. You can
put `COMPOSE_FILE=compose.yaml:compose.tls.yaml` in `.env` instead (`;` as the
separator on Windows) [unverified: not tested with this stack].

Certificates and Caddy state live in the `caddy-data` volume. Keep it, or
Caddy requests new certificates on the next start.

### Behind an existing reverse proxy

If nginx, Traefik or another proxy already terminates TLS on the host:

- Keep `SITE_ADDRESS=:8080` and run without `compose.tls.yaml`.
- Proxy `https://hub.example.com` to `http://127.0.0.1:${HTTP_PORT}`
  (default 8080). Compose publishes the port on all interfaces, so firewall
  it, or change the mapping in your own override file.
- Set `PUBLIC_URL=https://hub.example.com`, the external URL.
- Forward the `Host` header.
- Do not buffer `/api/dashboard/stream`. It is a server-sent event stream
  that keeps the dashboard up to date. The API sends `x-accel-buffering: no`,
  which nginx honours [unverified: other proxies may need their own
  setting]. If your proxy compresses responses, leave `text/event-stream`
  out. The stream sends a `: ping` comment every 25 seconds, so read
  timeouts above that are enough. If the stream cannot be kept open, the
  dashboard falls back to polling.

The API takes the client IP from `cf-connecting-ip`, else the first entry of
`x-forwarded-for` (`apps/api/src/modules/auth/service.ts`). `deploy/Caddyfile`
does not configure `trusted_proxies` [unverified: in that case Caddy sets
`X-Forwarded-For` to its own peer, which is your proxy's address, so
per-IP rate limits and recorded IPs will show the proxy].

### Realtime stream and the bundled Caddy

`deploy/Caddyfile` proxies `/api/dashboard/stream` in its own `handle` with
`flush_interval -1` and leaves it out of `encode`, so events reach the
browser as they are written instead of waiting in a compression or proxy
buffer. Caddy also flushes `text/event-stream` responses on its own
[unverified: from the Caddy `reverse_proxy` documentation; the explicit
setting makes it independent of that default]. The API turns off Bun's idle
timeout for this path only (`apps/api/src/index.ts`).

Through Cloudflare (proxied DNS record or Tunnel), server-sent events pass
through. The 25 second heartbeat keeps the connection under Cloudflare's
idle timeout [unverified: the exact Cloudflare idle limit for proxied and
tunnelled connections].

## Cloudflare setup (optional)

If your domain uses Cloudflare DNS, the dashboard's Cloudflare wizard can
set up public access for you. Platform admins find it under Admin >
Cloudflare. It needs a Cloudflare API token that you create. With it, the
wizard can:

- list your accounts and zones, so you pick an account, a zone and a
  hostname such as `hub.example.com`;
- create a Cloudflare Tunnel with a `CNAME` record for the hostname, and
  write the tunnel token to a file for the `cloudflared` container;
- or create an `A` or `AAAA` record that points the hostname at this
  server;
- create a Turnstile widget for the hostname, for the sign-in check.

The routes are listed in the
[API reference](api-reference.md#cloudflare-setup). [unverified: the
dashboard page's labels; it was built in parallel with this page.]

### Create the API token

In the Cloudflare dashboard, create a custom API token (My Profile > API
Tokens > Create Token) with these permissions:

| Type | Permission | Access | Used for |
| --- | --- | --- | --- |
| Account | Cloudflare Tunnel | Edit | Create the tunnel and read its token. |
| Account | Turnstile | Edit | Create the Turnstile widget. |
| Account | Account Settings | Read | List your accounts. |
| Zone | Zone | Read | List your zones. |
| Zone | DNS | Edit | Create the `CNAME`, `A` or `AAAA` record. |

Limit the token to the account and the zone you use. You only need
Cloudflare Tunnel for the tunnel path, and Turnstile only if you want the
widget. [unverified: permission names are taken from Cloudflare's
[API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
page, where the API calls "Edit" "Write"; check the labels in the token form.]

The wizard stores the token encrypted with `TENANT_SECRET_KEY` (SecretBox,
see [architecture](architecture.md#how-secrets-are-stored)) and never shows
it again. Delete or roll the token in Cloudflare when you no longer need it.

### Run the wizard

1. Start the stack as in the [Quick start](#quick-start-about-10-minutes),
   with `PUBLIC_URL=http://<server>:8080` in `.env`. If you plan to use the
   tunnel, add the `tunnel` profile from the start:

   ```bash
   docker compose --profile tunnel up -d
   docker compose --profile tunnel --profile mail-test up -d   # with Mailpit
   ```

   Until the wizard writes the token, `cloudflared` stops with
   `Failed to read token file` and Docker restarts it. The delay doubles
   after each failure; in a test it went from under a second to about 50
   seconds within two minutes [unverified: Docker's maximum delay]. This is
   expected and writes two log lines per try.
2. Open `http://<server>:8080`, create the admin account, and open
   Admin > Cloudflare.
3. Paste the API token. Pick the account, the zone and the hostname.
4. Choose one of the two paths below.
5. Update `.env` as the wizard tells you and restart (see each path).
6. Optionally create the Turnstile widget (see [Turnstile](#turnstile-keys-from-the-wizard)).

Sign-in works only on the address in `PUBLIC_URL`. After you change it, sign
in again on the new address; `http://<server>:8080` stops working for
sign-in.

### Path 1: Cloudflare Tunnel (no open ports)

Cloudflare's edge terminates HTTPS and the `cloudflared` container forwards
requests to `web` on port 8080 inside the Compose network. No inbound port
has to be open, and the server does not need a public IP address.

1. In the wizard, create the tunnel. It creates the tunnel and a `CNAME`
   record for the hostname, and writes the tunnel token to
   `CLOUDFLARE_TUNNEL_TOKEN_FILE` (`/var/lib/hub/cloudflared/token` in the
   `cloudflared-token` volume). The tunnel sends the hostname's traffic to
   `http://web:8080`. The wizard refuses if the hostname already has an
   `A` or `AAAA` record.
2. In `.env`, keep `SITE_ADDRESS=:8080` (Caddy serves plain HTTP behind the
   tunnel) and set:

   ```bash
   PUBLIC_URL=https://hub.example.com
   ```

3. Restart with the profile. Compose recreates the containers whose
   settings changed, and `cloudflared` picks up the token on its next try.
   The wizard may show `docker compose up -d`; keep `--profile tunnel`, or
   `cloudflared` is not started:

   ```bash
   docker compose --profile tunnel up -d
   ```

Every later `docker compose` command needs `--profile tunnel` too, or you
can put `COMPOSE_PROFILES=tunnel` in `.env`.
`docker compose --profile tunnel logs cloudflared` shows the connection. Port 8080 is still published on the host; firewall it, or
remove the mapping in your own override file, if only the tunnel should
reach the hub.

The `cloudflared` container runs as uid 1000, the API image's `bun` user, so
it can read the token file the API writes. The token lets anyone run your
tunnel: keep the volume private, and if it leaks, delete the tunnel in
Cloudflare and run the wizard again.

### Path 2: DNS record and Caddy HTTPS

The hostname points straight at the server and Caddy obtains the
certificate, as in [Public deployment with HTTPS](#public-deployment-with-https).
Ports 80 and 443 must be reachable from the internet.

1. In the wizard, create the DNS record. It creates an `A` record for an
   IPv4 address or an `AAAA` record for an IPv6 address. If you leave the
   address empty, the API detects the server's public address. The wizard
   refuses if the hostname already has a `CNAME` record. The record is proxied
   through Cloudflare unless you turn that off. [unverified: whether Caddy
   gets its certificate through Cloudflare's proxy with your zone's SSL
   settings; with a DNS-only record it works as without Cloudflare.]
2. In `.env`:

   ```bash
   SITE_ADDRESS=hub.example.com
   PUBLIC_URL=https://hub.example.com
   ```

3. Restart with the TLS override:

   ```bash
   docker compose -f compose.yaml -f compose.tls.yaml up -d
   ```

### Turnstile keys from the wizard

The wizard can create a Turnstile widget for the hostname. It stores the
site key in Postgres (`platform_settings`, key `cloudflare`) and the secret
key encrypted with `TENANT_SECRET_KEY`, and turns the Turnstile sign-in
check on. Every API process loads the keys within 15 seconds, so no restart
is needed. You can turn the check off again in Settings > Sign-in.

If `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are both set in `.env`,
those keys win over the wizard's keys. If `TENANT_SECRET_KEY` changes, the
stored secret cannot be decrypted and the wizard's keys are ignored; create
the widget again. See
[authentication](authentication.md#cloudflare-turnstile).

## First admin

A platform admin can act on every tenant and change platform settings
(platform providers, tenant status, quotas, which tenants may use the
platform's email and AI providers, sign-in settings).

**In the browser (default).** While the install has no accounts, the site
shows "Create the admin account" instead of the normal sign-in page ("Create
the first account" with `AUTH_FIRST_USER_ADMIN=false`). The system user behind
`SERVICE_KEY` does not count as an account. With `AUTH_FIRST_USER_ADMIN=true`
(the default), the first account becomes a platform admin and its email
counts as verified. It can be created even when sign-up is closed. After that
the install leaves setup mode for good.

Security: until the first account exists, anyone who can open the site can
create it and become the platform admin. Start the stack, then create the
account at once, before you open the site to others (DNS, firewall, proxy).
If that is not possible, set `AUTH_FIRST_USER_ADMIN=false` before the first
start and use the script below.

**With `promote-admin.ts`.** Use it to make another admin, when
`AUTH_FIRST_USER_ADMIN=false`, or to make an admin owner of the default
tenant. The account must have signed up first:

```bash
docker compose exec api bun run src/db/promote-admin.ts you@example.com
```

(`docker compose run --rm api bun run src/db/promote-admin.ts ...` also
works when `api` is not running.) The script:

- sets `users.role = 'admin'` for that email (the email must already exist);
- makes the user `owner` of the **default tenant**
  (`00000000-0000-4000-8000-000000000001`, slug `default`);
- warns when the email is not verified yet.

The first account made in the browser gets the same result: platform
admin and owner of the default tenant.

Reload the dashboard to see the admin pages. The role is read from the
database on every request.

The default tenant is the trusted, in-house one. It uses the platform
providers from `.env`, may send from any address, may use ad-hoc SMTP
credentials, and may call private network addresses. Every other tenant is
isolated. Only give people you trust membership or API keys in the default
tenant. See [Security checklist](#security-checklist).

If the verification email never arrives and you cannot fix SMTP right away,
you can mark your own address as verified in the database:

```bash
docker compose exec postgres psql -U hub -d hub \
  -c "update users set email_verified = true where email = 'you@example.com';"
```

## Sign-in settings

Better Auth is mounted at `{PUBLIC_URL}/api/identity`. Platform admins choose
the sign-in options in the dashboard (Settings > Sign-in): email and
password, Google, GitHub, open sign-up, email verification, allowed email
domains, Cloudflare Turnstile, the leaked-password check and two-factor. The
`AUTH_*` variables in `.env` are the defaults until an admin saves a change.
Changes apply to every API process within 15 seconds; no restart is needed.
At least one sign-in method must stay on. Full list:
[authentication](authentication.md#sign-in-settings).

By default email and password is on and needs email verification, and sign-up
is open. For a private install, close sign-up after creating your admin
account; invited people can still join.

Optional extras:

- **Cloudflare Turnstile** on sign-in, sign-up and password reset: create a
  Turnstile widget for your hostname, set `TURNSTILE_SITE_KEY` and
  `TURNSTILE_SECRET_KEY`, and restart `api`. Steps:
  [authentication](authentication.md#cloudflare-turnstile).
- **Leaked-password check**: needs outbound HTTPS from `api` to
  `api.pwnedpasswords.com`. See
  [authentication](authentication.md#leaked-passwords).

### Google and GitHub

Google and GitHub sign-in are each available when both their client id and
secret are set in `.env`. Restart `api` after changing them
(`docker compose up -d api`). Once the keys are set, a platform admin can
still switch each provider off in the sign-in settings.

| Provider | Where to create the client | Callback URL to register |
| --- | --- | --- |
| Google | Google Cloud Console, OAuth client ID, type "Web application". Authorized JavaScript origin: `{PUBLIC_URL}`. | `{PUBLIC_URL}/api/identity/callback/google` |
| GitHub | GitHub Settings, Developer settings, OAuth Apps. Homepage URL: `{PUBLIC_URL}`. | `{PUBLIC_URL}/api/identity/callback/github` |

```bash
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

The callback must match `PUBLIC_URL` exactly: same scheme, host and port.
Accounts with the same email link automatically across email, Google and
GitHub sign-in.

## Email

The hub sends through **platform providers** configured in `.env`, and
through **tenant providers** that each tenant adds in the dashboard. The
default tenant uses the platform providers. Other tenants use only their own
providers, unless a platform admin sets `allowPlatformProviders` for them.
Sign-up, password reset and invitation emails go through the default
tenant's providers.

Platform providers, tried in `EMAIL_PROVIDER_ORDER`:

| Provider | Settings | Notes |
| --- | --- | --- |
| `smtp` | `SMTP_HOST`, `SMTP_PORT`, `SMTP_DEFAULT_USER`, `SMTP_DEFAULT_PASS`, `SMTP_DEFAULT_FROM` | Port 465 uses TLS, 587 requires STARTTLS, other ports neither. The request's `from` address is used when given. |
| `zoho` | `ZOHO_SMTP_USER`, `ZOHO_SMTP_PASS`, `ZOHO_SMTP_FROM` (host `smtp.zoho.com:465` unless changed) | Always sends as `ZOHO_SMTP_FROM` (or the user). |
| `resend` | `RESEND_API_KEY`, `RESEND_DEFAULT_FROM` | Always sends as `RESEND_DEFAULT_FROM`. Its default is the hosted service's address, so set your own verified sender. |

Example with a real SMTP server and Resend as fallback:

```bash
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_DEFAULT_USER=hub@example.com
SMTP_DEFAULT_PASS=<smtp password>
SMTP_DEFAULT_FROM=hub@example.com
EMAIL_PROVIDER_ORDER=smtp,resend
RESEND_API_KEY=<resend api key>
RESEND_DEFAULT_FROM=hub@send.example.com
```

The sender display name is the request's name, else the signed-in user's
name, else `Rinci`. A name inside `SMTP_DEFAULT_FROM` is not used. See
[configuration](configuration.md#sender-names).

Once a platform admin changes the provider order on the Settings page (or
with `PUT /api/emails/providers`), the stored order in Valkey replaces
`EMAIL_PROVIDER_ORDER`. See
[configuration](configuration.md#runtime-email-routing).

## Branding

Name, logo, colours and landing text come from `branding/branding.json`,
which `web` serves from the `branding/` folder next to `compose.yaml`. No
rebuild is needed.

The self-hosted `web` image has the landing page off: signed-out visitors go
straight to sign-in. To show it, set `"landing": { "enabled": true }` in
`branding.json` (the example file already does). See
[branding](branding.md#landing-page-default).



```bash
cp branding/branding.example.json branding/branding.json
# edit it, add branding/logo.svg and branding/mark.svg, then reload the page
```

The full reference, examples and what is fixed at build time are in
[branding](branding.md). The name used in emails is `APP_NAME` in `.env`;
restart `api` and `worker` after changing it.

## Backups and restore

Back up three things:

| What | Holds | Without it |
| --- | --- | --- |
| Postgres (`postgres-data`) | Users, tenants, keys, providers (encrypted), workflows, runs, events, usage, logs | Everything is lost. |
| Valkey (`valkey-data`) | Queued and delayed jobs, task cron schedules, workflow schedulers, the email routing setting, rate-limit counters | Pending jobs are lost. **Task cron schedules exist only here.** Workflow schedules come back when each scheduled workflow is saved again. |
| `.env` | `TENANT_SECRET_KEY`, `BETTER_AUTH_SECRET`, `SERVICE_KEY`, `POSTGRES_PASSWORD` | A database backup without the same `TENANT_SECRET_KEY` cannot decrypt tenant provider secrets. |

Keep `.env` apart from the database dumps, and both somewhere safe.

### Postgres

Back up while the stack runs:

```bash
docker compose exec -T postgres pg_dump -U hub -d hub > hub-$(date +%F).sql
```

Restore into an empty database. Stop the app first, remove only the
Postgres volume, and start Postgres alone so `migrate` does not create
tables before the restore:

```bash
docker compose stop api worker web
docker compose rm -sf postgres migrate
docker volume ls | grep postgres-data          # note the full name, e.g. hub_postgres-data
docker volume rm <project>_postgres-data
docker compose up -d postgres
docker compose exec -T postgres psql -U hub -d hub < hub-2026-01-31.sql
docker compose up -d                           # migrate runs, then api, worker, web
```

Do not use `docker compose down -v` for this: it also deletes the Valkey
and Caddy volumes. `migrate` applies any migrations that are newer than
the backup.

### Valkey

Valkey writes every change to its append-only file under `/data`. Copy the
volume while Valkey is stopped, so the files are consistent:

```bash
docker compose stop valkey
docker run --rm --volumes-from "$(docker compose ps -aq valkey)" \
  -v "$PWD":/backup alpine tar czf /backup/valkey-$(date +%F).tgz -C /data .
docker compose start valkey
```

Restore by stopping Valkey and extracting the archive into the volume:

```bash
docker compose stop valkey worker api
docker run --rm --volumes-from "$(docker compose ps -aq valkey)" \
  -v "$PWD":/backup alpine sh -c "rm -rf /data/* && tar xzf /backup/valkey-2026-01-31.tgz -C /data"
docker compose up -d
```

[unverified: the Valkey backup and restore commands were not run against
this stack.]

### Data growth

The hub does not delete old rows. `api_usage_events`, `usage_records`,
`email_events`, `auth_events`, `app_logs` and `workflow_runs` grow with
traffic. Watch the database size, and prune old rows yourself if needed.
BullMQ keeps the last 100 completed jobs per queue and failed jobs for
24 hours (at most 500).

## Upgrades

```bash
git pull                         # new compose.yaml and migrations
# set HUB_VERSION in .env to the new release, then:
docker compose pull
docker compose up -d             # add the two -f flags if you use compose.tls.yaml
```

What happens:

1. Compose starts the new `hub-api` and `hub-web` images.
2. `migrate` runs `bun run src/db/migrate.ts`: it applies pending SQL
   migrations from `apps/api/drizzle/` under a Postgres advisory lock, then
   converts legacy BullMQ repeatable jobs to job schedulers. It is safe to
   run more than once.
3. `api` and `worker` start only if `migrate` exits with code 0. `web`
   waits for `api` to be healthy.

Before upgrading, read the release notes and back up Postgres. Migrations
only go forward: to roll back after a migration ran, restore the backup
taken before the upgrade and start the older images.

To roll back, set `HUB_VERSION` back to the previous release and start
again (restore the database first if the newer release ran a migration):

```bash
HUB_VERSION=<previous release> docker compose up -d
```

Running from source instead (your own changes, or an unreleased commit):
`docker compose up -d --build` builds both images from your checkout and
tags them with `HUB_VERSION`.

## Monitoring

| Check | What it tells you |
| --- | --- |
| `curl $PUBLIC_URL/live` | The API process answers: `{"name":"@rinci/hub","status":"healthy"}`. Compose uses it as the `api` health check. |
| `curl $PUBLIC_URL/health` | Also pings Postgres and Valkey (2 s timeout each). Returns `503` with the failing check when either is down. |
| `docker compose ps` | State and health of each container. `worker` has no health check. |
| `docker compose logs -f api worker` | JSON log lines (see below). |
| Dashboard, Logs page | 5xx errors and permanently failed jobs, per tenant (`LOG_TO_DATABASE`). |
| `{PUBLIC_URL}/openapi` | The interactive API reference; the spec is at `/openapi/json`. |

Note that `/` on `PUBLIC_URL` is the dashboard, not the API's root health
check.

Logs are JSON lines on stdout. Request lines carry `requestId`, `method`,
`path`, `statusCode` and `durationMs`, and after authentication `tenantId`
and `userId`. Worker lines carry `queue` and `jobId`. Error responses include
the `requestId` to search for. Credentials are redacted. The worker logs
`Queue workers started` once it is consuming; `Job permanently failed`
marks a job that used up its retries. Details:
[configuration](configuration.md#logging).

For alerting, poll `/health` from outside the host and alert on any non-200
answer, and alert on `Job permanently failed` in the worker logs.

## Scaling

Run more workers to process queues in parallel:

```bash
docker compose up -d --scale worker=3
```

Each worker process runs up to `WORKFLOW_CONCURRENCY` (default 5) workflow
runs and 5 task jobs at once. Email throughput is set by
`EMAIL_RATE_LIMIT_PER_SECOND`. Scaling `api` works the same way
[unverified: whether Caddy's `reverse_proxy api:3000` spreads requests over
all replicas depends on Docker DNS]. Service gateway cool-downs are kept per
API process.

Realtime dashboard updates work with any number of API replicas and workers:
every process publishes to Valkey pub/sub, and every API process subscribes
to the tenants its connected browsers need. The limit of 5 open streams per
user is counted per API process.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `required variable ... is missing a value` | A required `.env` value is empty. | Set `PUBLIC_URL`, `POSTGRES_PASSWORD`, `SERVICE_KEY`, `BETTER_AUTH_SECRET`, `TENANT_SECRET_KEY`, `SMTP_HOST`, `SMTP_DEFAULT_USER` and `SMTP_DEFAULT_PASS`. |
| Build fails at `COPY package.json bun.lock` | `bun.lock` is missing from the checkout. | Use a full clone of the repository; the images install with `--frozen-lockfile`. |
| `api` or `worker` restarts in a loop | Invalid setting. | `docker compose logs api` shows the variable, for example `SERVICE_KEY must be at least 16 characters`. |
| `migrate` failed; `api` and `worker` never start | Usually a password mismatch with an existing `postgres-data` volume (`POSTGRES_PASSWORD` only applies on first start). | `docker compose logs migrate`. Restore the old password, or change the `hub` user's password in Postgres. Then `docker compose up -d`. |
| Verification email does not arrive | SMTP settings, or the worker is not running. | Check `SMTP_*`, then `docker compose logs -f worker`. With Mailpit, look at `http://localhost:8025`. Port 587 needs STARTTLS on the server. |
| Worker log `Sender email address is required` | The sender has no dotted domain. | Use `hub@example.com`, not `hello@localhost`, in `SMTP_DEFAULT_FROM` (or `SMTP_DEFAULT_USER`). |
| Worker log `No email providers are configured for this tenant` | A non-default tenant has no providers and is not allowed the platform ones. | Add a tenant provider, or set `allowPlatformProviders` as platform admin. |
| Sign-in does not stick, or "invalid origin" | `PUBLIC_URL` differs from the browser address, or plain HTTP on a non-localhost host. | Match `PUBLIC_URL` exactly (`localhost` and `127.0.0.1` are different origins). With `NODE_ENV=production` cookies are `Secure`; browsers keep them only over HTTPS or on `localhost`. Use HTTPS for anything else. |
| `Sign-up is closed. Ask an admin for an invitation.` | Sign-up is off in the sign-in settings. | Invite the person to a tenant, or turn sign-up on. |
| `Accounts for this email domain are not allowed here` | The address is not in the allowed email domains. | Add the domain in the sign-in settings, or leave the list empty. |
| `Missing CAPTCHA response` on sign-in | Turnstile is on but the page sent no token. | Check that the Turnstile widget loads (hostname added in Cloudflare, `TURNSTILE_SITE_KEY` set). To get back in, turn it off with the service key: `PUT /api/settings/auth` with `{"turnstile": false}`, or remove both keys and restart `api`. |
| OAuth `redirect_uri_mismatch` | The registered callback differs from `PUBLIC_URL`. | Register `{PUBLIC_URL}/api/identity/callback/google` or `.../github` exactly. |
| `502` from Caddy | The API is down or restarting. | `docker compose ps`, `docker compose logs api`. |
| `/health` returns `503` | Postgres or Valkey is unreachable. | The response names the failing check; see `docker compose logs postgres valkey`. |
| `cloudflared` restarts with `Failed to read token file` | The wizard has not written the tunnel token yet. | Run the tunnel step of the [Cloudflare wizard](#cloudflare-setup-optional). Docker keeps retrying with a growing delay. |
| `cloudflared` log `Provided Tunnel token is not valid` | The token file holds a wrong or old token. | Run the tunnel step of the wizard again. |
| Wizard error `Could not write the tunnel token` | The `api` container cannot write to the token directory. | Keep the `cloudflared-token` volume mounted at `/var/lib/hub/cloudflared` in `api`. A volume first created with an older API image is owned by root. Stop the stack, remove the volume (`docker volume ls` shows it as `<project>_cloudflared-token`), start again, and rerun the tunnel step. |
| `cloudflared` log `permission denied` on the token | The container does not run as uid 1000. | Keep `user: "1000:1000"` on `cloudflared` in `compose.yaml`. |
| Certificate not issued | DNS or ports 80/443. | DNS must point at the host and both ports must be reachable from the internet. `docker compose logs web`. |
| Branding does not change | Wrong path, invalid JSON, or a cached page. | The file must be `branding/branding.json` next to `compose.yaml`. Open `{PUBLIC_URL}/branding/branding.json`: it must return JSON, not the app. Invalid fields are ignored one by one. |
| Tenant providers stopped working after an `.env` change | `TENANT_SECRET_KEY` changed. | Restore the old key, or re-enter every tenant secret. See [Security checklist](#security-checklist). |
| `429` responses | Per-IP, per-key, or per-tenant limit reached. | The `x-*-ratelimit-*` headers show which one. Raise the tenant setting or the env default ([configuration](configuration.md#tenancy-quotas-and-limits)). |

## Security checklist

- [ ] **Generate secrets with `openssl rand -hex 32`**: `POSTGRES_PASSWORD`,
  `SERVICE_KEY`, `BETTER_AUTH_SECRET`, `TENANT_SECRET_KEY`. Use different
  values. Keep `.env` out of version control (`.gitignore` already excludes
  it) and readable only by the operator (`chmod 600 .env`).
- [ ] **Know what rotating each secret does.**
  - `TENANT_SECRET_KEY`: the AES-256-GCM key for every tenant email
    provider, AI provider and service account secret. There is no
    re-encryption tool. After a change, every stored secret fails to
    decrypt: tenant email providers are skipped, and tenant AI and service
    calls fail. Rotate it only if it leaked, and then re-enter every tenant
    secret (dashboard, or `PATCH` with a new `secret`).
  - `BETTER_AUTH_SECRET`: signs sessions. Changing it signs everyone out
    [unverified: whether pending verification and reset links also stop
    working].
  - `SERVICE_KEY`: change it and update the scripts that use it. API keys
    (`hub_...`) are stored hashed and are not affected.
  - `POSTGRES_PASSWORD`: changing `.env` alone breaks the connection; change
    the `hub` user's password in Postgres at the same time.
- [ ] **Serve the hub over HTTPS** anywhere other than `localhost`.
- [ ] **Create the admin account first.** Until it exists, whoever opens the
  site first becomes platform admin. Create it right after starting the
  stack, before the site is reachable by others.
- [ ] **Close sign-up** for a private install, in the sign-in settings or
  with `AUTH_DISABLE_SIGNUP=true`, after creating your admin account. Consider
  allowed email domains, Turnstile and two-factor for admins.
- [ ] **Treat `SERVICE_KEY` as root.** It is a platform admin on every
  tenant. Use it from servers and scripts only. Give applications scoped
  `hub_...` API keys. The dashboard also accepts a key at sign-in and keeps
  it in the browser's session storage; avoid that on shared machines.
- [ ] **Know the private-address rules.** For every tenant except
  `default`, the hub refuses destinations that are `localhost`,
  `*.localhost`, `*.local` or `*.internal`, or that resolve to a private,
  loopback, link-local, CGNAT, benchmark, multicast or reserved address
  (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`,
  `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`,
  `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`, and the IPv6 equivalents
  including IPv4-mapped, NAT64 and 6to4 forms). This covers task webhooks,
  Telegram tasks, workflow `http` steps, tenant AI provider base URLs,
  service gateway base URLs, and tenant SMTP hosts and Resend endpoints.
  Webhooks and `http` steps do not follow redirects. The checks run when a
  provider is saved and again when it is used (`apps/api/src/libs/outbound.ts`).
- [ ] **Keep the default tenant small.** It is exempt from the rules above,
  so its admins and its API keys with `tasks:enqueue` or `workflows:run` can
  reach Postgres, Valkey and anything else on your network.
- [ ] **Grant platform flags carefully.** `allowPlatformProviders`,
  `allowAdhocSmtp` and `allowPlatformAi` let a tenant use your accounts. A
  tenant's own admins can turn off `enforceVerifiedDomains`, so a tenant with
  `allowPlatformProviders` can send from any domain through your providers.
- [ ] **Keep Postgres and Valkey unexposed.** Compose does not publish their
  ports and Valkey has no password; do not add `ports:` for them.
- [ ] **Scope the Cloudflare API token** to one account and one zone, and
  protect the `cloudflared-token` volume: the tunnel token in it lets anyone
  run your tunnel.
- [ ] **Do not run Mailpit in production.** It publishes every email on port
  8025 without a password.
- [ ] **Strip forged client-IP headers** if you put another proxy in front.
  The API trusts `cf-connecting-ip` and `x-forwarded-for` for per-IP limits
  and recorded IPs [unverified: Caddy as configured passes a client-supplied
  `cf-connecting-ip` through unchanged].
- [ ] **Know the built-in CORS origins.** The API always allows the hosted
  service's dashboard origins in addition to `AUTH_TRUSTED_ORIGINS`
  ([configuration](configuration.md#sign-in-and-auth)).
- [ ] **Rotate and revoke API keys** of people who leave (dashboard, or
  `POST /api/auth/api-keys/:id/renew` and `DELETE /api/auth/api-keys/:id`).
- [ ] **Keep the host, Docker and the hub up to date**, and back up before
  each upgrade.
