# Usage and limits

The hub records what each tenant uses (emails, AI calls and tokens, tasks,
workflow runs, service calls) and enforces request limits and per-tenant
budgets. Use this page to read usage, to understand a `429`, and to pick
limits for a tenant.

## What is metered

Each metered event is one usage record, owned by a tenant.

| Kind | One record per | `provider` | `model` | Units and tokens |
| --- | --- | --- | --- | --- |
| `email` | Email delivered (failed deliveries are not metered; they show in email events) | `smtp`, `zoho`, `resend`, or `tenant:<provider name>` | | 1 unit |
| `ai` | Provider call, including each failed fallback attempt (API calls and workflow `llm` steps) | `anthropic`, `openai`, `gemini` (platform) or `tenant:<provider name>` | Model id | 1 unit on success, 0 on failure. Input and output tokens. Cost when the provider has prices. |
| `task` | Task that ran successfully | `webhook` or `telegram` | | 1 unit |
| `workflow` | Workflow run that finished (succeeded, failed or cancelled after it started) | `workflow` | | 1 unit; marked failed unless the run succeeded |
| `service` | Call through the service gateway that got an answer, plus one failed record when no account could be reached | The service slug, for example `tavily` | The account name (empty for the "no account reached" record) | 1 unit; marked failed when the answer was `400` or higher |

Records also carry the user, the request id, a duration and, for AI calls
made by a workflow, the run id. Metering never fails the work it describes:
if a record cannot be written, it is logged and skipped.

Separately, every authenticated API request is logged as an API usage event
(method, path, status, duration, key, user). Those are what the dashboard's
**API usage**, **Overview** and **Analytics** pages show (`/api/dashboard`,
`/api/dashboard/usage`, `/api/dashboard/analytics`).

## GET /api/usage

Needs the `user` scope and a tenant. Returns the current tenant's metered
usage.

| Query | Type | Default | Meaning |
| --- | --- | --- | --- |
| `days` | integer 1 to 90 | `30` | How many days back (from now) to count. |

```bash
curl "$HUB_URL/api/usage?days=7" -H "Authorization: Bearer $HUB_API_KEY"
```

```json
{
  "days": 7,
  "rows": [
    { "kind": "ai", "provider": "tenant:anthropic-main", "model": "claude-sonnet-5-5", "units": 412, "failures": 3, "inputTokens": 183020, "outputTokens": 61244, "costUsd": 1.468326 },
    { "kind": "email", "provider": "tenant:acme-smtp", "model": null, "units": 1290, "failures": 0, "inputTokens": 0, "outputTokens": 0, "costUsd": 0 },
    { "kind": "service", "provider": "tavily", "model": "tavily-main", "units": 88, "failures": 2, "inputTokens": 0, "outputTokens": 0, "costUsd": 0 },
    { "kind": "workflow", "provider": "workflow", "model": null, "units": 31, "failures": 1, "inputTokens": 0, "outputTokens": 0, "costUsd": 0 }
  ],
  "daily": [
    { "day": "2026-12-11", "kind": "ai", "units": 64, "tokens": 35110 },
    { "day": "2026-12-11", "kind": "email", "units": 180, "tokens": 0 }
  ],
  "aiTokens": { "used": 35110, "limit": 1000000, "resetAt": "2026-12-12T06:12:40.000Z" }
}
```

| Field | Meaning |
| --- | --- |
| `days` | The window asked for. |
| `rows[]` | Totals per `kind`, `provider` and `model`. |
| `rows[].units` | Sum of units of successful records. |
| `rows[].failures` | Number of failed records. |
| `rows[].inputTokens`, `rows[].outputTokens` | Sum over all records. |
| `rows[].costUsd` | Sum of known costs in US dollars. Records without a price count as 0. |
| `daily[]` | Per day (`YYYY-MM-DD`, newest first) and kind. |
| `daily[].units` | Sum of units of **all** records, failed ones included (failed AI calls have 0 units; failed workflow runs and service calls have 1). |
| `daily[].tokens` | Input plus output tokens. |
| `aiTokens.used` | Tokens counted in the current AI token window. |
| `aiTokens.limit` | The tenant's token budget; `0` means no cap. |
| `aiTokens.resetAt` | When the current window ends. |

Day boundaries follow the database session's time zone [unverified: assumed
UTC in a default Postgres setup].

## Rate limits and budgets

| Limit | Applies to | Counted per | Default | Change it with |
| --- | --- | --- | --- | --- |
| IP | Every request to `/api` routes except `/api/auth/register`, `/api/auth/login` and `/api/identity/*` | Client IP | 120 per minute | Fixed |
| Credential | Every authenticated request (same routes) | API key, or user for sessions and the service key | 120 per minute | Fixed |
| Tenant requests | Every authenticated request that has a tenant | Tenant | 600 per minute | `requestsPerMinute`, `TENANT_DEFAULT_REQUESTS_PER_MINUTE` |
| Tenant emails | Emails accepted (API and workflow `email` steps) | Tenant | 120 per minute | `emailsPerMinute`, `TENANT_DEFAULT_EMAILS_PER_MINUTE` |
| Tenant AI requests | AI chat requests and workflow `llm` step attempts | Tenant | 60 per minute | `aiRequestsPerMinute`, `TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE` |
| Tenant AI tokens | Input plus output tokens of successful AI calls | Tenant | 1000000 per 24 hours (`0` = no cap) | `aiTokensPerDay`, `TENANT_DEFAULT_AI_TOKENS_PER_DAY` |
| Tenant service calls | Calls through `/api/services/<service>/...` | Tenant | 120 per minute | `serviceRequestsPerMinute`, `TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE` |

Tenant settings are set by platform admins (see
[Tenants](tenants.md#settings)); the `TENANT_DEFAULT_*` environment variables
set the hub-wide defaults.

Other limits:

| Limit | Default | Setting |
| --- | --- | --- |
| Tenants a non-admin user may own | 5 | `TENANT_MAX_OWNED_PER_USER` |
| Service gateway request body | 10 MB | `SERVICE_MAX_BODY_BYTES` |
| Service gateway call timeout | 120 s | `SERVICE_REQUEST_TIMEOUT_MS` |
| AI provider call timeout | 120 s | `AI_REQUEST_TIMEOUT_MS` |
| Workflow run time | 15 minutes | `WORKFLOW_MAX_RUN_MS` |
| Emails sent per second per worker | 5 | `EMAIL_RATE_LIMIT_PER_SECOND` |
| `/api/identity` (Better Auth, production only) | 100 requests per 10 s | Better Auth defaults [unverified: per-route rules for sign-in] |

### How counting works

- Each limit is a fixed window. The window starts with the first counted
  request and lasts one minute (24 hours for AI tokens); then the count starts
  again. The AI token window is not a sliding 24 hours.
- Counters live in Redis (Valkey), shared by every API process. If Redis is
  unreachable, each process counts in its own memory.
- The IP limit uses the `cf-connecting-ip` header, else the first address in
  `x-forwarded-for`. Requests with neither (for example direct calls inside a
  cluster) have no IP limit; the credential and tenant limits still apply.
- The IP limit does not depend on the credential [unverified: whether a
  request rejected with `401` is counted; that depends on the order in which
  Elysia runs the IP check and the authentication step].
- The credential and tenant limits are both counted on every authenticated
  request, even when one of them rejects it.
- The tenant email, AI and service budgets are counted when the work is
  accepted. A rejected request (for example a refused sender, checked first)
  does not use email budget, but an accepted email whose delivery fails does.
- An AI request is refused once the token window is used up. Tokens are only
  known after a call, so the last call can go over the budget.
- Requests rejected by the credential or tenant limit are recorded as API
  usage events with error code `RATE_LIMITED`.

## The 429 response

Every `429` has the standard error body. Its `code` is `VALIDATION_ERROR`.

```json
{
  "error": "VALIDATION_ERROR",
  "code": "VALIDATION_ERROR",
  "message": "API key limit exceeded",
  "timestamp": "2026-12-11T14:00:03.120Z",
  "path": "/api/emails/send",
  "requestId": "4c2f8e1a-7b3d-4e9f-a5c6-1d2e3f4a5b6c"
}
```

| Limit | `message` | `retry-after` header |
| --- | --- | --- |
| IP | `Too many requests, slow down` | yes |
| Credential | `API key limit exceeded` (also for sessions) | yes |
| Tenant requests | `Tenant request limit exceeded` | yes |
| Tenant emails | `Tenant email limit of <n>/minute exceeded; retry in <s>s` | no, the wait is in the message |
| Tenant AI requests | `Tenant AI limit of <n> requests/minute exceeded; retry in <s>s` | no |
| Tenant AI tokens | `Tenant AI token budget of <n>/24h is used up; retry in <s>s` | no |
| Tenant service calls | `Tenant service gateway limit of <n> calls/minute exceeded; retry in <s>s` | no |

`retry-after` is in seconds (at least 1).

### Rate limit headers

Responses carry the state of the request limits:

| Headers | Limit |
| --- | --- |
| `x-ratelimit-limit`, `x-ratelimit-remaining`, `x-ratelimit-reset` | IP (only when the request has a client IP header) |
| `x-auth-ratelimit-limit`, `x-auth-ratelimit-remaining`, `x-auth-ratelimit-reset` | Credential |
| `x-tenant-ratelimit-limit`, `x-tenant-ratelimit-remaining`, `x-tenant-ratelimit-reset` | Tenant requests (only when the request has a tenant) |

`*-reset` is a Unix time in seconds. Browsers can only read `x-request-id`
and `retry-after` from cross-origin responses; the rate-limit headers are
not exposed through CORS.

There are no headers for the email, AI and service budgets. Read the AI
token window from `GET /api/usage` (`aiTokens`).

### Handling 429

- Wait for `retry-after` seconds, or for the time in the message, then retry.
- Spread bursts: all limits are per minute (tokens per 24 hours).
- Ask a platform admin for higher tenant limits; the IP and credential
  limits (120 per minute) are fixed in the code. Use several keys if one
  application needs more than 120 requests per minute.

## Related

- [Tenants](tenants.md#settings)
- [Email](email.md)
- [AI gateway](ai-gateway.md)
- [Services](services.md)
- [Workflows](workflows.md)
- [API reference](api-reference.md)
