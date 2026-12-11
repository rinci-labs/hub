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
`/api/identity`. Three methods exist:

| Method | Available when | Notes |
| --- | --- | --- |
| Email and password | Always (sign-up can be turned off) | The email must be verified before sign-in. Passwords need at least 10 characters. Reset by email. `AUTH_DISABLE_SIGNUP=true` turns off self sign-up; invitations and social sign-in still work. |
| Google | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set | Google asks the user to pick an account each time. |
| GitHub | `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set | |

Accounts with the same email are linked automatically for Google and GitHub.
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

Sign up and sign in with curl:

```bash
curl -X POST "$HUB_URL/api/identity/sign-up/email" \
  -H "Origin: https://in.example.com" -H "Content-Type: application/json" \
  -d '{"name": "Ada Lovelace", "email": "ada@example.com", "password": "correct horse battery"}'

# After clicking the link in the verification email:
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

Who may renew or revoke a key: its owner, a tenant `admin` or `owner`, or a
platform admin. For anyone else, and for keys of other tenants, the answer is
`404 API key not found`. A key that is already revoked gives
`400 API key is already revoked`.

### List keys

`GET /api/dashboard/api-keys?limit=50` lists the tenant's keys (without
tokens) with owner, scopes, `lastUsedAt`, `expiresAt` and `revokedAt`. It
needs the tenant `admin` or `owner` role or a platform admin; it does not
check scopes. `limit` is 1 to 200, default 50.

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

Platform admins can act on any tenant, set platform-only tenant settings and
change platform email provider routing. Self-hosters make the first one with
`promote-admin.ts` (see [self-hosting](self-hosting.md)).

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
