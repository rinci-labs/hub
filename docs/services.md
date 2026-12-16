# Service gateway

Call outside APIs (Firecrawl, Tavily, Exa, Serper, Brave Search, Jina Reader,
or any HTTP API) through the hub. The hub keeps the API keys, picks an
account, and moves to the next account when one is rate limited or out of
credit. Your code only ever holds its hub key.

```bash
curl https://hub.example.com/api/services/firecrawl/v1/scrape \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com"}'
```

Everything after `/api/services/<service>/` is passed through: the method,
the rest of the path, the query string, the body and your headers. The
account's key is put in place of your hub credentials. The service's answer
comes back as it is, with three headers added:

| Header | Meaning |
| --- | --- |
| `x-hub-service` | The service that answered. |
| `x-hub-service-account` | The account that answered. |
| `x-hub-attempts` | How many accounts were tried. |

## Accounts

Add accounts in the dashboard (AI & automation > Services) or with the API. A service
can have as many accounts as you like.

```bash
curl https://hub.example.com/api/services/accounts \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"service": "firecrawl", "name": "firecrawl-main", "priority": 0, "secret": "fc-..."}'
```

| Field | Meaning |
| --- | --- |
| `service` | The slug in the call path. A preset (`firecrawl`, `tavily`, `exa`, `serper`, `brave`, `jina`) or your own, such as `acme`. |
| `name` | Unique within the tenant. Shown in `x-hub-service-account` and in usage. |
| `priority` | Lower is tried first. Accounts with the same priority take turns, so their quotas drain evenly. |
| `enabled` | Disabled accounts are skipped. |
| `config.baseUrl` | Required for a service without a preset; overrides the preset otherwise. |
| `config.authType` | `bearer` (Authorization: Bearer), `header`, `query` or `basic`. |
| `config.authName` | The header or query parameter name for `header` and `query`. |
| `secret` | The account's API key. Stored encrypted (AES-256-GCM, `TENANT_SECRET_KEY`) and never returned. For `basic`, use `user:password`. |

`GET /api/services/catalog` lists the presets with their base URLs and how
they take a key. `GET`, `PATCH` and `DELETE /api/services/accounts[/:id]`
manage accounts; changing them needs the tenant admin role.

## When the next account is tried

| The service answers | What happens |
| --- | --- |
| 401, 402, 403 | The key was refused or the account is out of credit. The next account is tried, whatever the method. This account rests for 5 minutes. |
| 429 | Rate limited. The next account is tried. This account rests for the `Retry-After` time (30 seconds when absent, 5 minutes at most). |
| 5xx | Tried on the next account only for `GET`, `HEAD` and `OPTIONS`. A `POST` may already have done its work, so its 5xx is returned to you. |
| Anything else | Returned to you. |

The last account's answer is returned as it is, even when it is an error.
Resting accounts are tried last rather than skipped. Rest times are kept in
each API process's memory and reset on restart.

If no account could be reached at all, the hub answers `502` with each
account's error.

## Access, limits and metering

- API keys need the `services:invoke` scope. Signed-in tenant admins can use
  the gateway from the dashboard's playground.
- Each tenant has a budget of calls per minute: `serviceRequestsPerMinute` in
  the tenant settings, or `TENANT_DEFAULT_SERVICE_REQUESTS_PER_MINUTE`
  (default 120).
- Bodies are held in memory so they can be sent to another account, up to
  `SERVICE_MAX_BODY_BYTES` (default 10 MB). Each call times out after
  `SERVICE_REQUEST_TIMEOUT_MS` (default 120 s).
- Every call is recorded in usage as kind `service`, with the service and the
  account that answered.
- Tenants other than the default one can only use public addresses, the same
  rule as their email and AI providers. The default tenant may point an
  account at an address inside your network.
- Cookies, `Set-Cookie`, forwarding headers and your hub credentials are
  never passed between you and the service.
