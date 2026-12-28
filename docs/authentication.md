# Authentication

This page explains how callers prove who they are, which tenant a request
acts on, and what each scope and role allows. Read it before you give a key to
an application or add people to a tenant.

## Three kinds of credentials

| Credential | Sent as | Who uses it | Scopes | Tenant |
| --- | --- | --- | --- | --- |
| API key (`hub_...`) | `Authorization: Bearer hub_...` | Applications and scripts | The scopes chosen when the key was created | Always the tenant the key was created in |
| Session | Better Auth session cookie | People signed in to the dashboard | `user` only | `x-tenant-id` header, else the user's first tenant |
| Service key | `Authorization: Bearer <SERVICE_KEY>` | The hub operator (self-hosted) | `*` (everything) | `x-tenant-id` header, else the `default` tenant |

The hub checks the bearer token first: the service key, then API keys. A
session cookie is only looked at when there is no bearer token. A request with
a wrong bearer token gets `401` even if it also carries a valid session
cookie.

Use API keys for machines. Keep the service key for bootstrapping and
platform administration.

## Signing in (people)

Sign-in is handled by [Better Auth](https://www.better-auth.com), mounted at
`/api/identity`. Three methods exist. Platform admins switch each one on or
off in the [sign-in settings](#sign-in-settings).

| Method | Available when | Notes |
| --- | --- | --- |
| Email and password | The `emailPassword` setting is on (default) | Passwords need at least 10 characters. Reset by email. By default the email must be verified before sign-in (`requireEmailVerification`). |
| Google | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set, and the `google` setting is on | Google asks the user to pick an account each time. |
| GitHub | `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set, and the `github` setting is on | |

The rules for new accounts (closed sign-up, allowed email domains) apply to
every method, including a first sign-in with Google or GitHub.

A Google or GitHub sign-in is linked to an existing account with the same
email only when the provider reports that address as verified.
OAuth callback URLs are `{BETTER_AUTH_URL}/api/identity/callback/google` and
`{BETTER_AUTH_URL}/api/identity/callback/github`.

The hub sends three emails through its own email queue: email verification,
password reset, and tenant invitations. Links in them point to
`DASHBOARD_URL`.

### Identity routes

Only these Better Auth routes are reachable. Any other path under
`/api/identity/` answers `404`. Request and response bodies are Better Auth's
own (version 1.7.30 in this repository).

| Method | Path | What it does |
| --- | --- | --- |
| POST | `/api/identity/sign-up/email` | Create an account. Body: `name`, `email`, `password`, optional `image`, `callbackURL`, `rememberMe`. Sends a verification email. |
| POST | `/api/identity/sign-in/email` | Sign in. Body: `email`, `password`, optional `callbackURL`, `rememberMe` (default `true`). Sets the session cookie. |
| POST | `/api/identity/sign-in/social` | Start Google or GitHub sign-in. Body: `provider` (`google` or `github`), optional `callbackURL`, `errorCallbackURL`, `newUserCallbackURL`, `disableRedirect`. |
| GET | `/api/identity/callback/:provider` | OAuth callback. |
| POST | `/api/identity/sign-out` | End the current session. |
| GET | `/api/identity/get-session` | The current session and user. |
| GET | `/api/identity/list-sessions` | The user's sessions. |
| POST | `/api/identity/revoke-session`, `/revoke-sessions`, `/revoke-other-sessions` | End one, all, or all other sessions. |
| GET | `/api/identity/verify-email` | Target of the verification link. A verified user is signed in. |
| POST | `/api/identity/send-verification-email` | Send the verification email again. |
| POST | `/api/identity/request-password-reset` | Send a reset email. Body: `email`, optional `redirectTo`. |
| GET | `/api/identity/reset-password/:token` | Target of the reset link. |
| POST | `/api/identity/reset-password` | Set a new password. Body: `newPassword`, `token`. |
| POST | `/api/identity/change-password` | Change the password of the signed-in user. |
| POST | `/api/identity/update-user` | Change the user's name or image. The hub keeps the user's role and status out of reach of this route. |
| GET | `/api/identity/list-accounts` | Linked sign-in accounts. |
| POST | `/api/identity/link-social`, `/unlink-account` | Link or unlink Google or GitHub. |
| GET | `/api/identity/error`, `/ok` | Better Auth status pages. |
| GET | `/api/identity/organization/get-invitation` | Read an invitation (by id). |
| POST | `/api/identity/organization/accept-invitation`, `/reject-invitation` | Answer an invitation. Body: `invitationId`. |
| GET | `/api/identity/organization/list-user-invitations` | Invitations sent to the signed-in user. |
| POST | `/api/identity/two-factor/enable` | Start two-factor setup. Body: `password`. Returns `totpURI` (for the QR code) and `backupCodes`. `403` when the `twoFactor` setting is off. |
| POST | `/api/identity/two-factor/get-totp-uri` | Show the authenticator URI again. Body: `password`. |
| POST | `/api/identity/two-factor/verify-totp` | Check a code from the authenticator app. Body: `code`. Finishes setup, or finishes a sign-in that asked for a second factor. |
| POST | `/api/identity/two-factor/verify-backup-code` | Finish a sign-in with a backup code instead. Body: `code`. |
| POST | `/api/identity/two-factor/generate-backup-codes` | Replace the backup codes. Body: `password`. |
| POST | `/api/identity/two-factor/disable` | Turn two-factor off for the signed-in user. Body: `password`. |

Sign up and sign in with curl:

```bash
curl -X POST "$HUB_URL/api/identity/sign-up/email" \
  -H "Origin: https://in.example.com" -H "Content-Type: application/json" \
  -d '{"name": "Ada Lovelace", "email": "ada@example.com", "password": "correct horse battery"}'

# After clicking the link in the verification email
# (only needed when requireEmailVerification is on):
curl -c cookies.txt -X POST "$HUB_URL/api/identity/sign-in/email" \
  -H "Origin: https://in.example.com" -H "Content-Type: application/json" \
  -d '{"email": "ada@example.com", "password": "correct horse battery"}'

curl -b cookies.txt "$HUB_URL/api/auth/me"
```

The `Origin` header must be one of `AUTH_TRUSTED_ORIGINS` [unverified: which
identity requests Better Auth rejects without it].

### Sessions

- A session is a cookie. Session data is cached in a signed cookie for up to
  5 minutes, so a change (for example a revoked session) can take up to 5
  minutes to be seen on every request.
- Cookies are `Secure` when `NODE_ENV=production`.
- When the dashboard and the API are on different subdomains, set
  `AUTH_COOKIE_DOMAIN` to the shared parent domain and list the dashboard
  origin in `AUTH_TRUSTED_ORIGINS` (comma separated).
- A session only carries the `user` scope. A signed-in user whose account is
  not `active` is treated as not signed in.
- Every new session is recorded as a `login` auth event.

## Sign-in settings

Sign-in options apply to the whole install. Platform admins change them in
the dashboard under Settings > Sign-in [unverified: the dashboard page is
being built; check the label once it ships], or with
`PUT /api/settings/auth` (see [API reference](api-reference.md#settings)).

Each setting starts from its default in the table below, most of them taken
from an environment variable. The defaults apply until a platform admin saves
a change. A save stores every setting in Postgres (table `platform_settings`,
key `auth`), and from then on the stored values win over the variables. See
[configuration](configuration.md#sign-in-settings-store).

| Setting (API field) | Default | Env variable | Effect |
| --- | --- | --- | --- |
| Email and password (`emailPassword`) | on | `AUTH_EMAIL_PASSWORD` | Sign-in and sign-up with email and password. |
| Google (`google`) | on | none | Google sign-in. Only takes effect when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. |
| GitHub (`github`) | on | none | GitHub sign-in. Only takes effect when `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set. |
| Allow sign-up (`signUp`) | on | `AUTH_DISABLE_SIGNUP` (inverted) | Anyone may create an account, with any method. When off, only people with a pending, unexpired invitation to their email, and the very first account of the install, can create one. Others get `Sign-up is closed. Ask an admin for an invitation.` |
| Require email verification (`requireEmailVerification`) | on | `AUTH_REQUIRE_EMAIL_VERIFICATION` | New email and password accounts get a verification email and must open the link before they can sign in. Always on while an allowed-domains list is set or sign-up is closed, whatever this setting says: otherwise anyone could claim an allowed or invited address. |
| Allowed email domains (`allowedEmailDomains`) | empty (any) | `AUTH_ALLOWED_EMAIL_DOMAINS` | Only addresses at these domains may create accounts. Subdomains count: `acme.com` also allows `eu.acme.com`. At most 50 domains. Others get `Accounts for this email domain are not allowed here`. Existing accounts can still sign in. |
| Cloudflare Turnstile (`turnstile`) | on when both Turnstile keys are set | none (keys: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`) | A Turnstile check on email sign-in, email sign-up and password reset requests. See [Cloudflare Turnstile](#cloudflare-turnstile). |
| Block leaked passwords (`blockLeakedPasswords`) | off | `AUTH_BLOCK_LEAKED_PASSWORDS` | Refuses passwords found in known data breaches, at sign-up, password change and password reset. See [Leaked passwords](#leaked-passwords). |
| Allow two-factor (`twoFactor`) | on | `AUTH_ALLOW_TWO_FACTOR` | Users may turn on two-factor sign-in. Off stops new enrolments only. See [Two-factor sign-in](#two-factor-sign-in). |
| Sign in with a key (`keySignIn`) | off | `AUTH_KEY_SIGN_IN` | The sign-in page offers "Use an API key or service key". Off hides that form only: API keys and the service key keep working against the API. |

Things to know:

- At least one sign-in method must stay on: email and password, or Google or
  GitHub with their keys set. A change that would leave none is refused with
  `400 Keep at least one sign-in method on: email and password, or a configured Google or GitHub app`.
- Google, GitHub and Turnstile switch off when their keys are missing,
  whatever the stored setting says. `GET /api/settings/auth` shows both the
  stored `settings` and the `effective` values.
- A change applies at once in the API process that saved it. Every other API
  process re-reads the settings every 15 seconds, so a change reaches all of
  them within 15 seconds.
- Better Auth fixes its options when it is built. When the settings change,
  each API process builds a new Better Auth instance with the new options.
  Sessions are stored in the database, so nobody is signed out.
- The domain and sign-up rules are checked when an account is created. They
  never remove or block existing accounts.
- Only a signed-in platform admin (or the service key) can read or change
  these settings. API keys get `403`, even an admin's, so a leaked key cannot
  open sign-up.
- Only the fields an admin changed are stored. The others keep following
  their environment variables.
- A Google or GitHub address the provider has not verified cannot pass an
  allowed-domains list or an invitation.
- The service key's system address (`AUTH_SYSTEM_EMAIL`) cannot be used to
  create an account, and the allowed-domains list also applies to people
  added through `POST /api/tenants/current/members` and
  `POST /api/auth/register`.
- Every change is logged as `platform.auth_settings_updated` with the changed
  fields, their new values and how the admin was signed in.
- Client secrets and the Turnstile secret key are never stored in the
  database. They only come from the environment.

The sign-in page reads the public part of these settings from
`GET /api/auth/config`, which needs no authentication:

```json
{
  "appName": "Rinci Hub",
  "methods": { "emailPassword": true, "google": false, "github": true },
  "signUp": false,
  "needsSetup": false,
  "firstUserBecomesAdmin": false,
  "requireEmailVerification": true,
  "allowedEmailDomains": ["acme.com"],
  "twoFactor": true,
  "keySignIn": false,
  "turnstileSiteKey": "0x4AAAAAAA..."
}
```

`turnstileSiteKey` is `null` when Turnstile is off. While `needsSetup` is
`true`, `methods.emailPassword` and `signUp` are always `true`, so the first
account can be created.

### Leaked passwords

With `blockLeakedPasswords` on, Better Auth's HaveIBeenPwned plugin checks
each new password against the Pwned Passwords range API. It uses k-anonymity:
the API computes the SHA-1 hash of the password and sends only its first five
characters to `https://api.pwnedpasswords.com/range/<prefix>`. The password
and the full hash never leave the server.

The API needs outbound HTTPS to `api.pwnedpasswords.com`. If that request
fails, the sign-up or password change fails too (Better Auth answers `500`),
so do not turn this on where the API has no internet access. A refused
password gets `400 This password appears in a known data breach. Choose a different one.`

### Cloudflare Turnstile

Turnstile is Cloudflare's check that a request comes from a person. With it
on, these requests must carry a Turnstile token in the `x-captcha-response`
header:

- `POST /api/identity/sign-in/email`
- `POST /api/identity/sign-up/email`
- `POST /api/identity/request-password-reset`

A missing token gets `400 Missing CAPTCHA response`. The API checks each token
with Cloudflare (`https://challenges.cloudflare.com/turnstile/v0/siteverify`),
so it needs outbound HTTPS to that host. Google and GitHub sign-in are not
checked. Scripts that sign in with email and password must solve the check
too, so give them API keys instead.

Set it up:

1. In the Cloudflare dashboard, open Turnstile and add a widget
   [unverified: menu names in the Cloudflare dashboard; they are not part of
   this repository].
2. Give it a name and add the hostname people use to open the dashboard, for
   example `hub.example.com` (the host of `PUBLIC_URL`). Add each hostname
   the sign-in page is served from. For local testing add `localhost`
   [unverified: whether Cloudflare accepts `localhost` as a hostname, or
   whether you should use its published test keys instead].
3. Choose the widget mode. "Managed" is Cloudflare's default
   [unverified: Cloudflare's current default mode].
4. Create the widget and copy the site key and the secret key.
5. Put them in the API's environment and restart the API (for Compose:
   `docker compose up -d api`):

   ```bash
   TURNSTILE_SITE_KEY=your-site-key
   TURNSTILE_SECRET_KEY=your-secret-key
   ```

6. The `turnstile` setting is on by default once both keys are set. Turn it
   off or on again in the sign-in settings.

The sign-in page loads the widget with the site key from `GET /api/auth/config`
and sends the token in the header [unverified: the sign-in page is being
built; check that it loads Cloudflare's script from
`challenges.cloudflare.com`, and allow that host if you add a Content
Security Policy].

## First run: the admin account

A fresh install has no accounts. The system user behind `SERVICE_KEY` does
not count. Until the first account exists, `GET /api/auth/config` answers
`needsSetup: true`, and the site shows "Create the admin account" instead of
the normal sign-in page. With `AUTH_FIRST_USER_ADMIN=false` it says "Create the
first account", and that an operator grants admin access on the server.

- The first account can always be created, even when sign-up is closed or
  email and password sign-in is off. The allowed email domains still apply.
- With `AUTH_FIRST_USER_ADMIN=true` (the default), the first account becomes
  a platform admin (`users.role = 'admin'`) and its email counts as
  verified, so it does not wait for a verification email.
- It becomes `owner` of the `default` tenant, like `promote-admin.ts` does.
- Once any account exists, the install never goes back to setup mode.

Security: whoever creates the first account becomes the platform admin.
Create it right after you start the hub, before the site is reachable by
anyone else. If you cannot, set `AUTH_FIRST_USER_ADMIN=false` and use
`promote-admin.ts` (see [self-hosting](self-hosting.md#first-admin)).

`promote-admin.ts` still works for every other case: a second admin, an
install with `AUTH_FIRST_USER_ADMIN=false`, or making an admin an owner of
the `default` tenant.

## Two-factor sign-in

People can protect their own account with a second factor: a time-based code
(TOTP) from an authenticator app, with backup codes as a fallback. There is
no email or SMS code.

For users:

1. Sign in, open your account settings and turn on two-factor sign-in
   [unverified: where the dashboard puts this control]. Enter your password.
2. Scan the QR code with an authenticator app, then type the 6-digit code it
   shows to finish.
3. Save the backup codes somewhere safe. Each one works once.
   The hub has no route for an admin to turn off another person's
   two-factor. Losing both the app and the codes locks you out of email and
   password sign-in.
4. From now on, after your password the sign-in page asks for a code from
   the app, or a backup code.

You can create new backup codes or turn two-factor off later. Both ask for
your password. Setting it up needs a password too, so an account that only
signs in with Google or GitHub cannot turn it on. The second factor is asked
for at email and password sign-in only. Google and GitHub sign-in do not ask
for it (Better Auth 1.7.30 behaviour).

For admins: the `twoFactor` setting (`AUTH_ALLOW_TWO_FACTOR`) only controls
whether people can turn it on. When it is off, `/two-factor/enable` answers
`403 Two-factor sign-in is turned off on this install`. People who already
use two-factor keep it and are still asked for a code. Their secrets are
stored encrypted in the `auth_two_factors` table.

## API keys

An API key is `hub_` followed by 64 hex characters. The hub stores only a hash
and the first 12 characters (`keyPrefix`, for example `hub_3f9a1c2b`). The full
token is returned once, at creation or renewal.

A key:

- belongs to one user (its owner) and one tenant;
- acts with the owner's role in that tenant (platform admins act as `owner`);
- has a fixed list of scopes;
- may have an expiry time (`expiresAt`).

A key stops working when it is revoked, when it expires, when its owner's
account is disabled, when the owner is removed from the tenant (removal also
revokes the owner's keys for that tenant), or when the tenant is suspended
(`403`).

### Create a key

`POST /api/auth/api-keys`. Needs the `user` scope (any signed-in session has
it). The key is created for the caller, in the caller's current tenant.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `name` | string, 1 to 120 chars | yes | | A label for the key. |
| `scopes` | array of scope names | no | `["emails:send"]` | What the key may do. An empty array also gives the default. `*` needs the tenant `admin` or `owner` role or a platform admin. |
| `expiresAt` | ISO 8601 date-time or `null` | no | `null` (never) | When the key stops working. The hub does not check that it is in the future. |

```bash
curl -X POST "$HUB_URL/api/auth/api-keys" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "billing-service", "scopes": ["emails:send", "ai:invoke"], "expiresAt": "2027-06-30T00:00:00Z"}'
```

```json
{
  "id": "5c4b3a29-1807-4f6e-9d5c-4b3a2918070f",
  "name": "billing-service",
  "keyPrefix": "hub_9e8d7c6b",
  "token": "hub_9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d",
  "scopes": ["emails:send", "ai:invoke"],
  "expiresAt": "2027-06-30T00:00:00.000Z",
  "createdAt": "2026-12-11T10:02:44.519Z"
}
```

| Response field | Type | Meaning |
| --- | --- | --- |
| `id` | string (UUID) | Key id, used to renew or revoke. |
| `name` | string | The label. |
| `keyPrefix` | string | First 12 characters of the token. |
| `token` | string | The full key. Shown only now. |
| `scopes` | array | Granted scopes. |
| `expiresAt` | string or `null` | Expiry. |
| `createdAt` | string | Creation time. |

### Renew a key

`POST /api/auth/api-keys/:id/renew`. Needs the `user` scope. Revokes the key
and creates a new one with the same owner, name, scopes and `expiresAt`. The
response is the new key (with `token`) plus `revokedKeyId`.

Renewing copies `expiresAt` as it is. Renewing an already expired key gives a
new key that is expired too.

```bash
curl -X POST "$HUB_URL/api/auth/api-keys/5c4b3a29-1807-4f6e-9d5c-4b3a2918070f/renew" \
  -H "Authorization: Bearer $HUB_API_KEY"
```

```json
{
  "id": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  "name": "billing-service",
  "keyPrefix": "hub_1a2b3c4d",
  "token": "hub_1a2b3c4d...",
  "scopes": ["emails:send", "ai:invoke"],
  "expiresAt": "2027-06-30T00:00:00.000Z",
  "createdAt": "2026-12-11T10:15:00.000Z",
  "revokedKeyId": "5c4b3a29-1807-4f6e-9d5c-4b3a2918070f"
}
```

### Revoke a key

`DELETE /api/auth/api-keys/:id`. Needs the `user` scope. The response is the
key without `token`, plus `revokedAt`.

```bash
curl -X DELETE "$HUB_URL/api/auth/api-keys/5c4b3a29-1807-4f6e-9d5c-4b3a2918070f" \
  -H "Authorization: Bearer $HUB_API_KEY"
```

```json
{
  "id": "5c4b3a29-1807-4f6e-9d5c-4b3a2918070f",
  "name": "billing-service",
  "keyPrefix": "hub_9e8d7c6b",
  "scopes": ["emails:send", "ai:invoke"],
  "expiresAt": "2027-06-30T00:00:00.000Z",
  "createdAt": "2026-12-11T10:02:44.519Z",
  "revokedAt": "2026-12-11T10:20:31.004Z"
}
```

Who may change, renew or revoke a key: its owner, a tenant `admin` or `owner`, or a
platform admin. For anyone else, and for keys of other tenants, the answer is
`404 API key not found`. A key that is already revoked gives
`400 API key is already revoked`.

### List keys

`GET /api/auth/api-keys`. Needs the `user` scope. Lists the caller's own keys
in the current tenant, newest first, including revoked and expired ones.
Tenant `admin` and `owner` members and platform admins may add `?all=true` to
list every key in the tenant; anyone else gets `403 Manager access required`.
The response never contains a token or a hash.

```bash
curl "$HUB_URL/api/auth/api-keys?all=true" \
  -H "Authorization: Bearer $HUB_API_KEY"
```

```json
{
  "all": true,
  "apiKeys": [
    {
      "id": "5c4b3a29-1807-4f6e-9d5c-4b3a2918070f",
      "name": "billing-service",
      "keyPrefix": "hub_9e8d7c6b",
      "scopes": ["emails:send", "ai:invoke"],
      "createdAt": "2026-12-11T10:02:44.519Z",
      "expiresAt": "2027-06-30T00:00:00.000Z",
      "lastUsedAt": "2026-12-11T11:40:02.000Z",
      "revokedAt": null,
      "status": "active",
      "owner": { "id": "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9", "email": "ada@acme.test", "name": "Ada" }
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `status` | `revoked` if `revokedAt` is set, else `expired` if `expiresAt` has passed, else `active`. |
| `lastUsedAt` | Last successful use, or `null`. |
| `owner` | The user the key acts as. |

`GET /api/dashboard/api-keys?limit=50` is the older manager list: the tenant's
keys (without tokens) with owner, scopes, `lastUsedAt`, `expiresAt` and
`revokedAt`. It needs the tenant `admin` or `owner` role or a platform admin;
it does not check scopes. `limit` is 1 to 200, default 50.

### Change a key

`PATCH /api/auth/api-keys/:id`. Needs the `user` scope. Changes the name,
scopes or expiry of a key that is not revoked; the token stays the same and the
change applies to the next request made with it. Send at least one field.

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string, 1 to 120 chars | New label. |
| `scopes` | non-empty array of scope names | Replaces the key's scopes. |
| `expiresAt` | ISO 8601 date-time or `null` | New expiry. Must be in the future; `null` means never. |

Who may change a key: the same people who may revoke it (see below). Rules for
scopes that are added (scopes the key already has may be kept or removed):

- `*` can only be added by a platform admin. Tenant owners and admins get
  `403 Only platform admins can grant the * scope`.
- A caller using an API key can only add scopes that key has itself (unless it
  has `*`), else `403 Cannot grant scopes this API key does not have: ...`.

```bash
curl -X PATCH "$HUB_URL/api/auth/api-keys/5c4b3a29-1807-4f6e-9d5c-4b3a2918070f" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "billing-v2", "scopes": ["emails:send"], "expiresAt": null}'
```

The response is the key in the list format above. A key of another tenant, or
one you may not manage, gives `404 API key not found`; a revoked key gives
`400 API key is revoked`; a past `expiresAt` gives
`400 expiresAt must be in the future`. Each change is written to the app log
(`app_logs`, message `auth.api_key_updated`) with the key id, prefix, owner and
the old and new values; nothing is written when no field changes.

### Add a user and issue a key in one step

`POST /api/auth/register` adds a new user to the current tenant as `member`
and returns an API key for them. The caller must be a tenant `admin` or
`owner` or a platform admin. This route does not check the caller's scopes and
is not counted by the hub's rate limits.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `email` | string (email) | yes | | The new user's email. |
| `name` | string, 1 to 120 chars | no | | Display name. |
| `scopes` | array of scope names | no | `["user", "emails:send"]` | Scopes of the issued key. `*` is refused (`403`), because the new user is a `member`. |

If the email already belongs to a user, the answer is
`409 This user already exists. Add them as a member; they can create their own API keys.`
Only a platform admin may issue a key this way for an existing user who is not
a platform admin.

The response has the same shape as `GET /api/auth/me` plus `apiKey` (the key
object with `token`). The key is named `Default login key`.

### Check a key

- `GET /api/auth/me` (needs the `user` scope) returns the caller.
- `POST /api/auth/login` returns the same body for an API key or the service
  key, and `401` for anything else (including sessions). It checks no scope.

| `me` field | Meaning |
| --- | --- |
| `user.id`, `user.email`, `user.name` | The caller. |
| `user.role` | Platform role: `admin`, `manager`, `user` or `service`. |
| `auth.method` | `api_key`, `service_key` or `session`. |
| `auth.provider` | `internal` (keys) or `better-auth` (sessions). |
| `auth.providerId` | Session id for sessions, else `null`. |
| `auth.scopes` | Scopes in effect. |
| `tenant` | `{id, slug, name, role}` of the tenant the request acts on, or `null`. |
| `platformAdmin` | `true` for platform roles `admin`, `manager` and `service`. |

## Service key

`SERVICE_KEY` (at least 16 characters) is set in the hub's environment. A
request with it acts as the built-in service user (`service@rinci.local`
unless `AUTH_SYSTEM_EMAIL` changes it), with every scope and the platform
admin role. It picks a tenant with `x-tenant-id`; without the header it uses
the `default` tenant as `owner`.

## Scopes

| Scope | Allows |
| --- | --- |
| `*` | Everything every other scope allows. Only tenant admins, owners and platform admins can create keys with it. The service key always has it. |
| `user` | Account and tenant management: `/api/auth/me`, creating, renewing and revoking API keys, every `/api/tenants` route, `GET /api/ai/models`, the `/api/ai/providers` routes, `GET /api/services/catalog`, the `/api/services/accounts` routes, `GET /api/usage`, the `/api/dashboard` summary, analytics, usage, logs and email events, and reading workflows. Role checks still apply on top. |
| `emails:send` | `POST /api/emails`, `POST /api/emails/send`, `POST /api/dashboard/email-events/:id/resend`. |
| `tasks:enqueue` | `POST /api/tasks`. |
| `ai:invoke` | `POST /api/ai/chat` and `POST /api/ai/chat/stream`. |
| `workflows:run` | Starting and cancelling runs. Also reading workflows and runs and `POST /api/workflows/validate`, like `user`. With the tenant `admin` role it also allows creating, updating and deleting workflows. |
| `services:invoke` | Calls through `/api/services/<service>/...`. |

Signed-in sessions only have `user`. Where a route accepts "the scope or a
tenant admin session" (AI chat, service calls, starting and cancelling
workflow runs), a session of a tenant `admin` or `owner`, or a platform admin,
is allowed without the scope.

A few routes check no scope at all, only authentication or a role:
`GET /api/emails/providers` (any authenticated caller),
`PUT /api/emails/providers` (platform admin), `GET /api/dashboard/users` and
`GET /api/dashboard/api-keys` (tenant admin), `POST /api/auth/register`
(tenant admin) and `POST /api/auth/login`.

A missing scope gives `403 Missing required scope: <scope>`.

## Which tenant a request acts on

| Caller | Tenant |
| --- | --- |
| API key | The key's tenant. An `x-tenant-id` naming another tenant gives `403 This API key belongs to a different tenant`. The same tenant (by id or slug, any case) is accepted. |
| Session or service key with `x-tenant-id` | That tenant (id or slug). Unknown tenant: `404 Tenant not found`. Not a member: `403 Not a member of this tenant`. Platform admins may pick any tenant and act as `owner`. |
| Service key without the header | The `default` tenant, as `owner`. |
| Session without the header | The user's oldest active membership. If there is none and the user's email is verified, a tenant that has verified the email's domain, which the user joins as `member`. Otherwise no tenant. |

A suspended tenant gives `403 Tenant is suspended` when it is selected.
Routes that need a tenant answer
`403 No tenant selected. Send an x-tenant-id header or create a tenant first.`
when there is none.

## Roles

There are two kinds of roles.

**Platform role** (`users.role`, global):

| Role | Meaning |
| --- | --- |
| `admin` | Platform admin. |
| `manager` | Platform admin (same rights as `admin` in the API). |
| `service` | The service key's user. Platform admin. |
| `user` | Everyone else. |

Platform admins can act on any tenant, set platform-only tenant settings,
change platform email provider routing and change the
[sign-in settings](#sign-in-settings). On a fresh install the first account
becomes one (see [First run](#first-run-the-admin-account)). Make more with
`promote-admin.ts` (see [self-hosting](self-hosting.md#first-admin)).

**Tenant role** (per membership): `owner`, `admin` or `member`. Ranks are
`member` < `admin` < `owner`; "admin" below means `admin` or `owner`.

| Action | member | admin | owner | platform admin |
| --- | :-: | :-: | :-: | :-: |
| Use the scopes of their own keys (send email, call AI, run workflows, call services) | yes | yes | yes | yes |
| Create keys for themselves (any scope except `*`) | yes | yes | yes | yes |
| Create keys with `*` | | yes | yes | yes |
| Renew or revoke other members' keys | | yes | yes | yes |
| Read the current tenant and its sender domains | yes | yes | yes | yes |
| Own dashboard data (`scope=mine`) | yes | yes | yes | yes |
| Tenant-wide dashboard data (`scope=all`), user and key lists | | yes | yes | yes |
| Rename the tenant, set `enforceVerifiedDomains` | | yes | yes | yes |
| Members, invitations, domains, email providers, AI providers, service accounts | | yes | yes | yes |
| Create, update and delete workflows | | yes | yes | yes |
| AI chat, service calls and workflow runs from a dashboard session (no scope) | | yes | yes | yes |
| Grant or take away `owner` | | | yes | yes |
| Tenant status, limits, platform provider and platform AI access, ad-hoc SMTP | | | | yes |
| Platform email provider routing | | | | yes |
| Sign-in settings | | | | yes |
| List every tenant (`GET /api/tenants?all=true`) | | | | yes |

An API key acts with its owner's tenant role, so an admin's key with the
`user` scope can manage the tenant.

## Errors

| Status | `code` | `message` | Why |
| --- | --- | --- | --- |
| 401 | `UNAUTHORIZED` | `Missing or invalid authentication token` | No credential, an unknown, revoked or expired key, a disabled user, or a key whose owner left the tenant. |
| 403 | `FORBIDDEN` | `Missing required scope: <scope>` | The credential lacks the scope. |
| 403 | `FORBIDDEN` | `This API key belongs to a different tenant` | `x-tenant-id` names another tenant. |
| 403 | `FORBIDDEN` | `Not a member of this tenant` | Session with `x-tenant-id` of a tenant the user is not in. |
| 403 | `FORBIDDEN` | `Tenant is suspended` | The selected tenant is suspended. |
| 403 | `FORBIDDEN` | `Only tenant admins can create keys with the * scope` | |
| 403 | `FORBIDDEN` | `Manager access required` | `POST /api/auth/register` or a dashboard admin route by a non-admin. |
| 404 | `NOT_FOUND` | `Tenant not found` | Unknown `x-tenant-id`. |
| 404 | `NOT_FOUND` | `API key not found` | Unknown key, or a key you may not manage. |
| 400 | `VALIDATION_ERROR` | `API key is already revoked` | |
| 409 | `CONFLICT` | `This user already exists. ...` | `POST /api/auth/register` for an existing user. |
| 429 | `VALIDATION_ERROR` | `API key limit exceeded` / `Tenant request limit exceeded` / `Too many requests, slow down` | Rate limits, see [Usage and limits](usage-and-limits.md). |
| 503 | `SERVICE_UNAVAILABLE` | `Database is unavailable` | The key could not be stored. |

## Limits

- Every authenticated request counts against the per-IP, per-key (or
  per-user) and per-tenant limits. `POST /api/auth/register`,
  `POST /api/auth/login` and the `/api/identity` routes are not counted by
  the hub's limits. In production Better Auth applies its own rate limit to
  `/api/identity` (default 100 requests per 10 seconds) [unverified: the
  stricter per-route rules Better Auth adds for sign-in routes].
- Invitations expire after 7 days.
- A non-admin user may own at most `TENANT_MAX_OWNED_PER_USER` tenants
  (default 5).

## Related

- [Getting started](getting-started.md)
- [Tenants](tenants.md)
- [Usage and limits](usage-and-limits.md)
- [API reference](api-reference.md)
- [Self-hosting](self-hosting.md)
