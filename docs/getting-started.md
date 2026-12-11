# Getting started

This page takes you from nothing to four working calls: one email, one AI
call, one service gateway call and one workflow run. Every call uses an API
key. Read it once from top to bottom; later pages go into detail.

Rinci Hub is a multi-tenant API. Everything you create (keys, providers,
workflows, usage) belongs to one **tenant** (an organization). An **API key**
always acts on the tenant it was created in.

## Where the hub runs

| Deployment | API base | Dashboard |
| --- | --- | --- |
| Hosted | `https://hub.rin.ci` (routes under `/api`) | `https://in.rin.ci` |
| Self-hosted | Your own address, for example `https://hub.example.com` | Your own address ([self-hosting](self-hosting.md)) |

All examples use two shell variables:

```bash
export HUB_URL=https://hub.example.com   # the server root, without /api
export HUB_API_KEY=hub_...               # created in step 2
```

The interactive API reference (OpenAPI) is served at `$HUB_URL/openapi`, and
the raw spec at `$HUB_URL/openapi/json`.

## 1. Get an account and a tenant

1. Open the dashboard and sign up with email and password, or with Google or
   GitHub when the hub has them configured. Email sign-ups must confirm their
   address from the email they receive before they can sign in. Passwords
   need at least 10 characters.
2. Create a tenant from the dashboard, or with the API (`POST /api/tenants`,
   see [Tenants](tenants.md)). You become its `owner`.

Two shortcuts exist:

- If a tenant has verified the domain of your (verified) email address, you
  join it automatically as a `member` the first time you sign in without any
  other membership.
- On a fresh self-hosted hub, the first account you create in the browser
  becomes platform admin and owner of the built-in `default` tenant (see
  [first run](authentication.md#first-run-the-admin-account)). For other
  accounts the operator can run
  `bun run src/db/promote-admin.ts you@example.com` (see
  [self-hosting](self-hosting.md)).

## 2. Get an API key

An API key looks like `hub_` followed by 64 hex characters. It is shown
**once**, when it is created. Store it like a password.

Pick scopes for what the key may do. For this guide you need:

| Scope | Used for |
| --- | --- |
| `user` | Tenant setup calls and reading usage |
| `emails:send` | Sending email |
| `ai:invoke` | AI calls |
| `services:invoke` | Service gateway calls |
| `workflows:run` | Starting workflow runs |

Every scope is described in [Authentication](authentication.md#scopes).

### With the API, from a signed-in session

Sign in once with curl to get a session cookie, then create a key for
yourself. The `Origin` header must be one of the hub's trusted dashboard
origins (`AUTH_TRUSTED_ORIGINS`) [unverified: whether Better Auth rejects a
cookie-less sign-in without an `Origin` header].

```bash
curl -c cookies.txt -X POST "$HUB_URL/api/identity/sign-in/email" \
  -H "Origin: https://in.example.com" \
  -H "Content-Type: application/json" \
  -d '{"email": "ada@example.com", "password": "correct horse battery"}'

curl -b cookies.txt -X POST "$HUB_URL/api/auth/api-keys" \
  -H "Content-Type: application/json" \
  -H "x-tenant-id: acme" \
  -d '{
    "name": "getting-started",
    "scopes": ["user", "emails:send", "ai:invoke", "services:invoke", "workflows:run"]
  }'
```

`x-tenant-id` takes the tenant id or slug. Without it, a signed-in user acts
on their first tenant.

Response:

```json
{
  "id": "7d1e4b9a-2c3f-4e5d-8a6b-9c0d1e2f3a4b",
  "name": "getting-started",
  "keyPrefix": "hub_3f9a1c2b",
  "token": "hub_3f9a1c2b5e7d4f60a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718",
  "scopes": ["user", "emails:send", "ai:invoke", "services:invoke", "workflows:run"],
  "expiresAt": null,
  "createdAt": "2026-12-11T09:30:00.000Z"
}
```

### With the service key (self-hosted operators)

The service key (`SERVICE_KEY`) is a platform credential with every scope.
Use it to bootstrap, then switch to API keys. A key created with it belongs
to the hub's service user and acts as `owner` of the tenant.

```bash
curl -X POST "$HUB_URL/api/auth/api-keys" \
  -H "Authorization: Bearer $HUB_SERVICE_KEY" \
  -H "x-tenant-id: acme" \
  -H "Content-Type: application/json" \
  -d '{"name": "backend", "scopes": ["user", "emails:send", "ai:invoke"]}'
```

### From the dashboard

Tenant admins can add a new user and issue that user a key in one step on the
**Settings** page (it calls `POST /api/auth/register`). The **Users** page
lists keys and can renew or revoke them. The dashboard does not have a form
to create an extra key for yourself; use the API call above for that.

### Check the key

```bash
curl "$HUB_URL/api/auth/me" -H "Authorization: Bearer $HUB_API_KEY"
```

```json
{
  "user": { "id": "0b6f3c1d-9a2e-4f8b-b7c6-5d4e3f2a1b0c", "email": "ada@example.com", "name": "Ada", "role": "user" },
  "auth": { "method": "api_key", "provider": "internal", "providerId": null, "scopes": ["user", "emails:send", "ai:invoke", "services:invoke", "workflows:run"] },
  "tenant": { "id": "3f6c2a1e-8d4b-4c7a-9e21-5b0f1d2c3a4e", "slug": "acme", "name": "Acme", "role": "owner" },
  "platformAdmin": false
}
```

## 3. Prepare the tenant (once)

A new tenant starts isolated:

- It cannot use the hub's own (platform) email providers or AI keys until a
  platform admin allows it.
- It may only send from domains it has verified by DNS.

So, before the first email and AI call, a tenant admin (a key with the `user`
scope whose owner is `admin` or `owner`) sets up the tenant's own providers.
On the built-in `default` tenant of a self-hosted hub, the platform providers
are allowed and any sender address works, so you can skip this step there.

```bash
# Claim a sender domain. The response holds a DNS TXT record to publish.
curl -X POST "$HUB_URL/api/tenants/current/domains" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"domain": "acme.com"}'

# After publishing _rinci-hub.acme.com TXT "rinci-hub-verify=<token>":
curl -X POST "$HUB_URL/api/tenants/current/domains/<domainId>/verify" \
  -H "Authorization: Bearer $HUB_API_KEY"

# An email provider (here: Resend; the API key goes in "secret").
curl -X POST "$HUB_URL/api/tenants/current/email-providers" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"name": "acme-resend", "type": "resend", "config": {"defaultFrom": "hello@acme.com"}, "secret": "re_..."}'

# An AI provider.
curl -X POST "$HUB_URL/api/ai/providers" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"name": "anthropic-main", "type": "anthropic", "config": {"defaultModel": "claude-sonnet-5-5"}, "secret": "sk-ant-..."}'

# A service gateway account.
curl -X POST "$HUB_URL/api/services/accounts" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"service": "tavily", "name": "tavily-main", "secret": "tvly-..."}'
```

Details: [Tenants](tenants.md), [AI gateway](ai-gateway.md),
[Services](services.md). Adding providers needs `TENANT_SECRET_KEY` to be set
on the hub; without it these calls answer `503`.

## 4. Send your first email

```bash
curl -X POST "$HUB_URL/api/emails/send" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -H "x-idempotency-key: welcome-ada-1" \
  -d '{
    "to": "ada@example.org",
    "from": "Acme <hello@acme.com>",
    "subject": "Welcome to Acme",
    "body": "<p>Hi Ada, your account is ready.</p>"
  }'
```

```json
{ "queued": true }
```

`queued: true` means the email was accepted and put on the queue. Delivery
happens in the background worker. Follow it on the dashboard's **Email
events** page or with `GET /api/dashboard/email-events`. See [Email](email.md).

## 5. Make your first AI call

```bash
curl -X POST "$HUB_URL/api/ai/chat" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "claude-sonnet-5-5", "prompt": "Say hello in five words."}'
```

```json
{
  "text": "Hello there, nice to meet!",
  "model": "claude-sonnet-5-5",
  "provider": "anthropic",
  "providerName": "anthropic-main",
  "source": "tenant",
  "finishReason": "end_turn",
  "usage": { "inputTokens": 14, "outputTokens": 9, "totalTokens": 23 },
  "costUsd": null,
  "latencyMs": 812,
  "attempts": []
}
```

`costUsd` is `null` until you give the provider prices. Streaming, model
naming and fallback are in [AI gateway](ai-gateway.md).

## 6. Make your first service call

Everything after `/api/services/<service>/` goes to the service as is. The
hub puts the account's key in place of yours.

```bash
curl -X POST "$HUB_URL/api/services/tavily/search" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"query": "Rinci Hub"}'
```

The body is the service's own answer. The headers `x-hub-service`,
`x-hub-service-account` and `x-hub-attempts` say which account answered. See
[Services](services.md).

## 7. Run your first workflow

Creating a workflow needs a tenant admin. This one asks a model for a summary
and returns it.

```bash
curl -X POST "$HUB_URL/api/workflows" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "summarize",
    "definition": {
      "steps": [
        { "id": "summary", "type": "llm", "model": "claude-sonnet-5-5",
          "prompt": "Summarize in one sentence: {{ input.text }}" }
      ],
      "output": { "summary": "{{ steps.summary.output.text }}" }
    }
  }'
```

The response contains the workflow `id`. Start a run and wait up to 30
seconds for the result:

```bash
curl -X POST "$HUB_URL/api/workflows/<workflowId>/runs" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"input": {"text": "Rinci Hub sends email, calls AI models and runs workflows."}, "waitMs": 30000}'
```

```json
{
  "id": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "workflowId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
  "workflowVersion": 1,
  "status": "succeeded",
  "trigger": "api",
  "input": { "text": "Rinci Hub sends email, calls AI models and runs workflows." },
  "steps": {
    "summary": {
      "status": "succeeded",
      "output": { "text": "Rinci Hub is one API for email, AI and workflows.", "model": "claude-sonnet-5-5", "provider": "anthropic-main", "usage": { "inputTokens": 31, "outputTokens": 12 } },
      "attempts": 1,
      "startedAt": "2026-12-11T09:41:02.114Z",
      "finishedAt": "2026-12-11T09:41:03.020Z",
      "durationMs": 906
    }
  },
  "output": { "summary": "Rinci Hub is one API for email, AI and workflows." },
  "error": null,
  "createdAt": "2026-12-11T09:41:02.010Z",
  "startedAt": "2026-12-11T09:41:02.100Z",
  "finishedAt": "2026-12-11T09:41:03.031Z"
}
```

If the run is not done when `waitMs` runs out, you get it with status
`queued` or `running`; poll `GET /api/workflows/runs/<runId>`. See
[Workflows](workflows.md).

## 8. See what you used

```bash
curl "$HUB_URL/api/usage?days=7" -H "Authorization: Bearer $HUB_API_KEY"
```

See [Usage and limits](usage-and-limits.md).

## TypeScript client

`packages/api-client` (`@rinci/api-client`) wraps the API with
[Eden Treaty](https://elysiajs.com/eden/treaty/overview), typed from the API
source. It is a private workspace package in this repository, not an npm
package, so it is usable from code inside this monorepo (or a copy of it).

It exports:

| Export | What it does |
| --- | --- |
| `createRinciApiClient(baseUrl)` | Returns a typed client. `baseUrl` is the server root (`$HUB_URL`), without `/api`. A trailing `/` is removed. |
| `bearerHeaders(token?, tenant?)` | Builds `authorization: Bearer <token>` and, when given, `x-tenant-id: <tenant>`. Returns `undefined` when both are empty. |
| `unwrapEden(result)` | Returns `data`, or throws an `Error` whose message is the API's error `message`, with `(request <requestId>)` appended when the response has one. |
| `RinciApi`, `ApiData<T>`, `ApiError<T>` | Types for the client and for a route's data and error. |

Example [unverified: not type-checked in this review]:

```ts
import { bearerHeaders, createRinciApiClient, unwrapEden } from "@rinci/api-client";

const hub = createRinciApiClient(process.env.HUB_URL!);
const headers = bearerHeaders(process.env.HUB_API_KEY);

const queued = unwrapEden(
  await hub.api.emails.send.post(
    { to: "ada@example.org", subject: "Hello", body: "Sent from Rinci Hub." },
    { headers },
  ),
);

const answer = unwrapEden(
  await hub.api.ai.chat.post({ model: "claude-sonnet-5-5", prompt: "Hi" }, { headers }),
);

const run = unwrapEden(
  await hub.api.workflows({ id: workflowId }).runs.post(
    { input: { text: "..." }, waitMs: 30_000 },
    { headers },
  ),
);
```

## Errors you may hit on the way

| Status | `message` (example) | Why |
| --- | --- | --- |
| `401` | `Missing or invalid authentication token` | No key, a wrong key, a revoked or expired key, or the key owner left the tenant. |
| `403` | `Missing required scope: emails:send` | The key lacks the scope. Create a key with it. |
| `403` | `No tenant selected. Send an x-tenant-id header or create a tenant first.` | A signed-in user with no tenant. |
| `403` | `Sender domain "acme.com" is not a verified domain of this tenant` | Verify the domain first (step 3). |
| `400` | `This tenant has no AI providers; add one under /api/ai/providers` | Add an AI provider (step 3). |
| `404` | `No enabled account for service "tavily"` | Add a service account (step 3). |
| `429` | `API key limit exceeded` | More than 120 requests a minute with one key. Wait for `retry-after` seconds. |

The full error format is in the [API reference](api-reference.md#errors).

## Related

- [Authentication](authentication.md)
- [Tenants](tenants.md)
- [Email](email.md)
- [AI gateway](ai-gateway.md)
- [Services](services.md)
- [Workflows](workflows.md)
- [Usage and limits](usage-and-limits.md)
- [API reference](api-reference.md)
