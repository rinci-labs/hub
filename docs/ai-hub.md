# AI hub: gateway and workflows

The hub is no longer only a mail relay. Every channel — email, scheduled tasks,
AI calls and workflow runs — goes through the same core:

| Core piece | What it does |
| --- | --- |
| Tenants (see [multi-tenancy.md](multi-tenancy.md)) | Every key, provider, workflow, run and usage record belongs to one tenant. |
| Queues (`{email}`, `{task}`, `{workflow}`) | One BullMQ registry (`libs/queue.ts`) and one worker process that declares each queue the same way. |
| Quotas (`modules/tenants/quota.ts`) | Per-tenant budgets: requests/min, emails/min, AI requests/min, AI tokens per rolling 24h. |
| Usage (`usage_records`, `GET /api/usage`) | One row per email sent, AI call, task run and workflow run, with tokens and cost. |
| Logs | Every line carries `requestId`, `tenantId`, `jobId` and, in workflows, `runId`. |

## AI gateway

One API in front of three provider families:

| `type` | Covers |
| --- | --- |
| `anthropic` | Claude, via the Messages API |
| `openai` | OpenAI and anything OpenAI-compatible: OpenRouter, Groq, Together, vLLM, Ollama (`baseUrl` …/v1) |
| `gemini` | Google Gemini API |

### Calling it

```bash
curl -X POST https://hub.example.com/api/ai/chat \
  -H "authorization: Bearer $HUB_KEY" -H "content-type: application/json" \
  -d '{"model":"anthropic/claude-sonnet-5-5","fallbackModels":["openai/gpt-5"],"prompt":"Hello"}'
```

- Needs an API key with the `ai:invoke` scope (or a tenant-admin dashboard session).
- `prompt` or `messages` (`[{role: "user"|"assistant", content}]`), optional `system`,
  `maxTokens`, `temperature`, `topP`, `stop`, `json: true` (the parsed object comes back as `json`).
- The response has `text`, `model`, `provider`, `providerName`, `usage`, `costUsd`, `latencyMs`
  and `attempts` (providers that failed before the one that answered).
- `POST /api/ai/chat/stream` takes the same body and answers with server-sent events:
  `start`, `delta` {text}, then `done` (same body as `/ai/chat`) or `error`.
- `GET /api/ai/models` lists what the tenant can reach.

### Model names and routing

| You send | Routed to |
| --- | --- |
| `claude-…`, `gpt-…`/`o…`, `gemini-…` | The vendor is inferred from the name. |
| `anthropic/<model>`, `openai/<model>`, `gemini/<model>` | That provider type. |
| `<provider name>/<model>` | That one tenant provider, e.g. `openrouter/meta-llama/llama-4`. |
| `anthropic` (type or provider name alone) | That provider's `defaultModel`. |
| nothing | `AI_DEFAULT_MODEL`. |

Routes are tried in this order: the tenant's own providers (lowest `priority` first),
then platform providers (env keys, in `AI_PROVIDER_ORDER`) if the tenant may use them,
then the same for each entry of `fallbackModels`. A provider without a `models`
allowlist only gets models of its own vendor; list a model in `models` to send it to a
proxy anyway. The next route is tried on rate limits, 5xx, timeouts, network errors and
auth errors; errors caused by the request itself (400/413/422) are returned at once.
Streaming falls back only until the first token is sent.

### Providers per tenant

Tenant admins manage them under `GET/POST/PATCH/DELETE /api/ai/providers` or on the
dashboard's **AI gateway** page:

```json
{
  "name": "openrouter",
  "type": "openai",
  "priority": 0,
  "config": {
    "baseUrl": "https://openrouter.ai/api/v1",
    "models": ["meta-llama/llama-4-maverick"],
    "defaultModel": "meta-llama/llama-4-maverick",
    "pricing": { "*": { "inputPerMTok": 0.2, "outputPerMTok": 0.6 } }
  },
  "secret": "sk-or-…"
}
```

- `secret` is encrypted with `TENANT_SECRET_KEY` (AES-256-GCM, bound to tenant and row) and never returned.
- `pricing` is optional, in USD per million tokens, keyed by model or `"*"`. With it, usage
  records carry a cost. Without it, cost is left empty; the hub does not guess prices.
- Tenants other than the default may only use public `baseUrl`s (private, loopback and
  cluster addresses are refused when the provider is saved and again before each call).

### Platform providers and budgets

`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (+ `OPENAI_BASE_URL`) and `GEMINI_API_KEY` configure
platform providers. The default tenant uses them; other tenants only after a platform
admin sets `allowPlatformAi: true` in their settings.

| Tenant setting (platform admins only) | Env default |
| --- | --- |
| `allowPlatformAi` | default tenant: true; others: false |
| `aiRequestsPerMinute` | `TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE` (60) |
| `aiTokensPerDay` (rolling 24h, 0 = no cap) | `TENANT_DEFAULT_AI_TOKENS_PER_DAY` (1,000,000) |

Every AI request counts, including ones that fail. Tokens are added after each call, and
a request is refused once the 24h budget is used up.

## Workflows

A workflow is a DAG of steps, stored per tenant, run on the `{workflow}` queue on demand
or on a cron schedule.

```json
{
  "steps": [
    { "id": "summarize", "type": "llm", "model": "anthropic/claude-sonnet-5-5",
      "prompt": "Summarize: {{ input.text }}" },
    { "id": "classify", "type": "llm", "needs": ["summarize"], "json": true,
      "prompt": "Return {\"urgent\": true|false} for: {{ steps.summarize.output.text }}" },
    { "id": "hook", "type": "http", "needs": ["classify"], "url": "https://example.com/hook",
      "body": { "summary": "{{ steps.summarize.output.text }}" }, "retries": 2 },
    { "id": "notify", "type": "email", "needs": ["summarize", "classify"],
      "when": "{{ steps.classify.output.json.urgent }}",
      "to": "{{ input.notify }}", "subject": "Urgent", "text": "{{ steps.summarize.output.text }}" }
  ],
  "output": { "summary": "{{ steps.summarize.output.text }}" }
}
```

| Step `type` | Fields | `output` |
| --- | --- | --- |
| `llm` | `model`, `fallbackModels`, `prompt` or `messages`, `system`, `maxTokens`, `temperature`, `json` | `{text, json?, model, provider, usage}` |
| `http` | `url`, `method` (POST), `headers`, `body` | `{status, contentType, body}` (JSON parsed) |
| `email` | `to`, `subject`, `text`/`html`, `from` | `{queued, id}` |
| `transform` | `value` | the rendered `value` |

Every step also takes `needs`, `when`, `retries` (0–5), `timeoutMs` (default 120s) and `continueOnError`.

- **Templates** are `{{ path }}` lookups into `input`, `steps.<id>.output|status|error` and
  `run`. A string that is only one expression keeps the value's type. There is no code
  evaluation.
- **Validation** (`POST /api/workflows/validate`, also on save): unique ids, known `needs`,
  no cycles, and a step may only read steps it depends on.
- **Execution**: ready steps run in parallel (up to 8 at once). Retryable failures
  (network, 429, 5xx, timeouts) are retried with backoff. A failed step skips its
  dependents unless it has `continueOnError`. Skipped steps don't block dependents, so
  `when` can be used to branch.
- **Safety**: steps run with the tenant's own policy: sender-domain checks, email and AI
  quotas, and provider routing. `http` steps of non-default tenants can only reach public
  addresses, redirects are not followed, and responses are capped at 1 MB. Step outputs
  are capped at 512 KB, and a run at `WORKFLOW_MAX_RUN_MS` (15 min).
- **Durability**: each run stores a snapshot of the definition it started with. Step state
  is saved as it changes, so a run picked up again after a worker crash skips finished
  steps. Email steps use a fixed job id per run and step, so a retry never sends twice.

### API

| Route | |
| --- | --- |
| `GET/POST /api/workflows`, `GET/PATCH/DELETE /api/workflows/:id` | Manage (create/update/delete: tenant admin). A new definition bumps `version`. |
| `POST /api/workflows/:id/runs` `{input, waitMs}` | Start a run (`workflows:run` scope or tenant-admin session); `waitMs` (≤ 120000) waits for the result. |
| `GET /api/workflows/:id/runs`, `GET /api/workflows/runs`, `GET /api/workflows/runs/:runId` | Run status, per-step state and output. |
| `POST /api/workflows/runs/:runId/cancel` | Cancel a queued or running run. |

`schedule: {cron, timezone?, input?}` runs the workflow on a BullMQ job scheduler
(`wf_<workflowId>`). Disabling the workflow or clearing the schedule removes it.

## Usage

`GET /api/usage?days=30` returns totals by kind, provider and model, a daily series, and
the current 24h AI token window. The dashboard shows it on the AI gateway page.

## Migration

`drizzle/0006_ai_hub_orchestration.sql` only adds tables and enums (`tenant_ai_providers`,
`usage_records`, `workflows`, `workflow_runs`). It needs `0004_multi_tenancy` and `0005_better_auth` first.
