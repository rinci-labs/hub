# AI gateway

One API in front of three model provider families: Anthropic, any
OpenAI-compatible server, and Google Gemini. The hub picks a provider account
for the model you ask for, falls back to the next one when a provider fails,
applies the tenant's quotas, and records tokens and cost.

Use it when your application should not hold model API keys, should survive
one provider being down, or needs per-tenant budgets and usage numbers.

## Concepts

| Thing | What it is |
| --- | --- |
| Provider type | `anthropic` (Messages API), `openai` (OpenAI Chat Completions and compatible servers such as OpenRouter, Groq, vLLM, Ollama), `gemini` (Gemini API). |
| Tenant provider | An account the tenant added: a type, a name, an API key, optional base URL, model allowlist, default model and prices. |
| Platform provider | An account from the hub's environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`). The default tenant may use them; other tenants only with `allowPlatformAi`. |
| Route | One provider account plus one model. A request becomes an ordered list of routes. |
| Source | `tenant` or `platform`, in responses and usage. |

## Chat

`POST /api/ai/chat` needs the `ai:invoke` scope, or a dashboard session of a
tenant admin.

```bash
curl -X POST "$HUB_URL/api/ai/chat" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "anthropic/claude-sonnet-5-5",
    "fallbackModels": ["openai/gpt-5"],
    "system": "You answer in one short sentence.",
    "messages": [{"role": "user", "content": "What is an idempotency key?"}],
    "maxTokens": 200,
    "temperature": 0.2
  }'
```

```json
{
  "text": "A unique value sent with a request so repeating it does not repeat the effect.",
  "model": "claude-sonnet-5-5",
  "provider": "anthropic",
  "providerName": "anthropic-main",
  "source": "tenant",
  "finishReason": "end_turn",
  "usage": { "inputTokens": 18, "outputTokens": 42, "totalTokens": 60 },
  "costUsd": 0.000684,
  "latencyMs": 1240,
  "attempts": []
}
```

### Request fields

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `model` | string, 1 to 256 chars | no | `AI_DEFAULT_MODEL` | Model to use. See [Model names](#model-names-and-routing). |
| `fallbackModels` | array of up to 5 strings | no | | Models to try, in order, after the routes for `model`. |
| `prompt` | string, up to 1000000 chars | one of `prompt`/`messages` | | Shorthand for one user message. Ignored when `messages` is non-empty. |
| `messages` | array of up to 500 `{role, content}` | one of `prompt`/`messages` | | `role` is `user` or `assistant`; `content` is a string up to 1000000 chars. |
| `system` | string, up to 1000000 chars | no | | System instruction. |
| `maxTokens` | integer 1 to 200000 | no | `1024` | Output token limit. |
| `temperature` | number 0 to 2 | no | provider default | |
| `topP` | number 0 to 1 | no | provider default | |
| `stop` | array of up to 8 strings (1 to 200 chars) | no | | Stop sequences. |
| `json` | boolean | no | `false` | Ask for one JSON object. See [JSON mode](#json-mode). |

When neither `model` nor `fallbackModels` is given, `AI_DEFAULT_MODEL` is
used. If that is not set either, the answer is
`400 No model given and AI_DEFAULT_MODEL is not set`.

### Response fields

| Field | Type | Meaning |
| --- | --- | --- |
| `text` | string | The model's text. |
| `json` | any or `null` | Only when the request had `json: true`: the parsed text, or `null` if it is not valid JSON. |
| `model` | string | The model id the provider reported. |
| `provider` | `anthropic`, `openai`, `gemini` | Provider type that answered. |
| `providerName` | string | Tenant provider name, or the type for platform providers. |
| `source` | `tenant` or `platform` | |
| `finishReason` | string or `null` | The provider's own stop reason (for example `end_turn`, `stop`, `STOP`, `max_tokens`). |
| `usage.inputTokens`, `usage.outputTokens`, `usage.totalTokens` | number | Token counts reported by the provider. For Gemini, output includes thinking tokens. |
| `costUsd` | number or `null` | Cost from the provider's configured prices; `null` when there are none. See [Pricing and cost](#pricing-and-cost). |
| `latencyMs` | number | Time of the successful provider call. |
| `attempts` | array of `{provider, model, error}` | Routes that failed before the one that answered. `provider` is `tenant:<name>` or the platform type. |

## Streaming

`POST /api/ai/chat/stream` takes the same body and answers with
server-sent events (`content-type: text/event-stream`).

```bash
curl -N -X POST "$HUB_URL/api/ai/chat/stream" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "claude-sonnet-5-5", "prompt": "Count to three."}'
```

```text
event: start
data: {"provider":"anthropic","providerName":"anthropic-main","model":"claude-sonnet-5-5"}

event: delta
data: {"text":"One, "}

event: delta
data: {"text":"two, three."}

event: done
data: {"text":"One, two, three.","model":"claude-sonnet-5-5","provider":"anthropic","providerName":"anthropic-main","source":"tenant","finishReason":"end_turn","usage":{"inputTokens":12,"outputTokens":8,"totalTokens":20},"costUsd":null,"latencyMs":930,"attempts":[]}
```

| Event | Data | When |
| --- | --- | --- |
| `start` | `{provider, providerName, model}` | Just before the first `delta`. Not sent if the model returns no text. |
| `delta` | `{text}` | Each piece of text. |
| `done` | Same body as `POST /api/ai/chat` | Last event on success. |
| `error` | `{code, message, attempts}` | Last event on failure. `code` is an error code such as `SERVICE_UNAVAILABLE` or `VALIDATION_ERROR`. |

Fallback to the next route happens only before the first `delta`. After text
has been sent, a failure ends the stream with `error`. If the client
disconnects, the hub stops the provider call.

Problems found before the stream starts (validation, missing scope, quota,
no route) are normal JSON error responses with their HTTP status, not
events.

## Model names and routing

| You send | Meaning |
| --- | --- |
| `claude-sonnet-5-5` | A bare model id. The vendor is guessed from the name: `claude...` is Anthropic, `gemini...` or `models/gemini...` is Gemini, `gpt...`, `o<digit>...`, `chatgpt...`, `text-embedding...` is OpenAI. Other names have no guessed vendor. |
| `anthropic/claude-sonnet-5-5` | Only providers of that type (`anthropic`, `openai`, `gemini`). |
| `my-openrouter/meta-llama/llama-4-maverick` | Only the tenant provider named `my-openrouter`, with the rest (`meta-llama/llama-4-maverick`) as the model. |
| `anthropic` or `my-openrouter` (no slash) | That type or provider, with the tenant provider's `defaultModel`. |
| `meta-llama/llama-4-maverick` | A prefix that is neither a provider name nor a type is part of the model id. |

Prefixes are matched without regard to case. A tenant provider name is
checked before the type names, so a provider named `openai` captures
`openai/...`.

### Route order

For `model`, then each entry of `fallbackModels`:

1. The tenant's enabled providers, lowest `priority` first (then oldest
   first), that may serve the model:
   - a provider named in the prefix serves any model;
   - with a `models` allowlist, the model must be in it;
   - without an allowlist, a provider does not get a model whose guessed
     vendor is another type (list the model in `models` to send it anyway);
   - with no model in the spec, the provider's `defaultModel` is used; a
     provider without one is skipped.
2. If the tenant may use platform AI, the platform providers in
   `AI_PROVIDER_ORDER` (default `anthropic,openai,gemini`) whose type matches
   the prefix or the guessed vendor. A model with no guessed vendor goes to
   every platform provider. Platform routes need an explicit model and are
   skipped when the spec names a tenant provider.

Duplicate routes are dropped.

### Fallback

The next route is tried when a provider call fails with:

- a network error, a timeout (`AI_REQUEST_TIMEOUT_MS`, default 120 s) or a
  malformed response;
- any HTTP error other than `400`, `413` and `422` (so `401`, `403`, `404`,
  `408`, `409`, `429`, `5xx` all fall back);
- a redirect (the hub never follows provider redirects).

A `400`, `413` or `422` from a provider is caused by the request itself and
is returned at once as `400 VALIDATION_ERROR`, with each attempt in the
message. When every route fails, the answer is
`503 All AI providers failed: <provider>/<model>: <error>; ...`.

## JSON mode

With `json: true`:

| Provider | What the hub does |
| --- | --- |
| Anthropic | Adds "Respond with a single valid JSON object and nothing else." to the system instruction. |
| OpenAI-compatible | Adds the same instruction and sends `response_format: {"type": "json_object"}`. |
| Gemini | Sends `responseMimeType: "application/json"`. |

The response's `json` is the text parsed as JSON, after removing a
surrounding Markdown code fence. It is `null` when parsing fails; `text` is
always returned.

## Pricing and cost

The hub does not know model prices. You set them per tenant provider in
`config.pricing`, in US dollars per million tokens, keyed by model id or by
`"*"` for every model:

```json
{ "pricing": { "claude-sonnet-5-5": { "inputPerMTok": 3, "outputPerMTok": 15 }, "*": { "inputPerMTok": 1, "outputPerMTok": 5 } } }
```

Cost = `inputTokens * inputPerMTok / 1000000 + outputTokens * outputPerMTok / 1000000`,
rounded to whole micro-dollars. The model key is the routed model id (as you
asked for it, without the provider prefix). Platform providers have no
prices, so their `costUsd` is always `null`.

Every call, its tokens, cost, latency and any fallback are recorded; see
[GET /api/usage/ai](usage-and-limits.md#get-apiusageai) for the statistics and
the dashboard's AI gateway Overview tab for the charts.

## Tenant AI providers

Tenant admins manage the tenant's providers. All routes need the `user`
scope and the tenant `admin` role. Storing a key needs `TENANT_SECRET_KEY`
on the hub (otherwise `503`).

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `name` | string, 1 to 64 chars: letters, digits, `.`, `_`, `-`, starting with a letter or digit | yes (create) | | Unique within the tenant. Used as a model prefix. |
| `type` | `anthropic`, `openai`, `gemini` | yes (create) | | Cannot be changed later. |
| `priority` | integer 0 to 1000 | no | `0` | Lower is tried first. |
| `enabled` | boolean | no | `true` | Disabled providers are skipped. |
| `config.baseUrl` | URL, up to 2048 chars | no | Platform base URL for the type (see below) | API base. For OpenAI-compatible servers, the `.../v1` URL. Tenants other than the default may only use public addresses. |
| `config.models` | array of up to 200 strings | no | none (any model of its vendor) | Allowlist. |
| `config.defaultModel` | string | no | | Model used when a request names only the provider or type. |
| `config.pricing` | object: model id or `"*"` to `{inputPerMTok, outputPerMTok}` (0 to 10000) | no | | Prices for cost. |
| `secret` | string, 1 to 4096 chars | yes (create) | | The provider API key. Encrypted, never returned. |

Unknown `config` fields are rejected. Default base URLs (from the hub's
environment): `ANTHROPIC_BASE_URL` (`https://api.anthropic.com`),
`OPENAI_BASE_URL` (`https://api.openai.com/v1`), `GEMINI_BASE_URL`
(`https://generativelanguage.googleapis.com/v1beta`).

| Method | Path | What |
| --- | --- | --- |
| GET | `/api/ai/providers` | `{"providers": [...]}` |
| POST | `/api/ai/providers` | Create. |
| PATCH | `/api/ai/providers/:id` | Change `name`, `priority`, `enabled`, `config` or `secret`. A sent `config` **replaces** the whole stored config. |
| DELETE | `/api/ai/providers/:id` | Response `{"deleted": true}`. |

```bash
curl -X POST "$HUB_URL/api/ai/providers" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "openrouter",
    "type": "openai",
    "priority": 10,
    "config": {
      "baseUrl": "https://openrouter.ai/api/v1",
      "models": ["meta-llama/llama-4-maverick"],
      "defaultModel": "meta-llama/llama-4-maverick",
      "pricing": {"*": {"inputPerMTok": 0.2, "outputPerMTok": 0.6}}
    },
    "secret": "sk-or-..."
  }'
```

```json
{
  "id": "6e5d4c3b-2a19-4807-b6f5-e4d3c2b1a098",
  "name": "openrouter",
  "type": "openai",
  "priority": 10,
  "enabled": true,
  "config": {
    "baseUrl": "https://openrouter.ai/api/v1",
    "models": ["meta-llama/llama-4-maverick"],
    "defaultModel": "meta-llama/llama-4-maverick",
    "pricing": { "*": { "inputPerMTok": 0.2, "outputPerMTok": 0.6 } }
  },
  "hasSecret": true,
  "createdAt": "2026-12-11T12:00:00.000Z",
  "updatedAt": "2026-12-11T12:00:00.000Z"
}
```

A non-default tenant's `baseUrl` is checked when it is saved and again
before every call. A blocked address fails the call with `400` and stops the
fallback.

## Models available to the tenant

`GET /api/ai/models` (needs the `user` scope) lists what the tenant can
reach: its enabled providers, then the platform providers if allowed.

```json
{
  "defaultModel": "anthropic/claude-sonnet-5-5",
  "providers": [
    { "source": "tenant", "name": "openrouter", "type": "openai", "models": ["meta-llama/llama-4-maverick"], "defaultModel": "meta-llama/llama-4-maverick" },
    { "source": "platform", "name": "anthropic", "type": "anthropic", "models": [], "defaultModel": null }
  ]
}
```

`defaultModel` is `AI_DEFAULT_MODEL` or `null`. Platform providers list no
models.

## Platform providers

Set in the hub's environment: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (with
`OPENAI_BASE_URL` for a compatible server), `GEMINI_API_KEY`, the matching
`*_BASE_URL`, `AI_PROVIDER_ORDER`, `AI_DEFAULT_MODEL` and
`AI_REQUEST_TIMEOUT_MS`. A type is a platform provider only when its key is
set. They serve the default tenant, and other tenants after a platform admin
sets `allowPlatformAi: true` ([Tenants](tenants.md#settings)).

## Workflows

Workflow `llm` steps use the same routing, fallback, quotas and metering.
See [Workflows](workflows.md#llm).

## Errors

| Status | `code` | `message` (example) | Why |
| --- | --- | --- | --- |
| 400 | `VALIDATION_ERROR` | (validation details, including "Send prompt or a non-empty messages array") | Neither `prompt` nor `messages` given, or another invalid field. |
| 400 | `VALIDATION_ERROR` | `No model given and AI_DEFAULT_MODEL is not set` | |
| 400 | `VALIDATION_ERROR` | `This tenant has no AI providers; add one under /api/ai/providers` | Non-default tenant without providers or platform access. |
| 400 | `VALIDATION_ERROR` | `No AI providers are configured` | Default tenant (or one with platform access) and nothing configured. |
| 400 | `VALIDATION_ERROR` | `No configured AI provider serves: gpt-5` | Providers exist, none matches the model. |
| 400 | `VALIDATION_ERROR` | `tenant:openrouter/x: openai error 400: ...` | The provider rejected the request (400, 413, 422). |
| 400 | `VALIDATION_ERROR` | `Destination host "..." resolves to a private address` | Non-default tenant with a private `baseUrl`. |
| 403 | `FORBIDDEN` | `Missing required scope: ai:invoke` | |
| 403 | `FORBIDDEN` | `Tenant admin role required` | Provider management by a member. |
| 404 | `NOT_FOUND` | `AI provider not found` | |
| 409 | `CONFLICT` | `An AI provider named "openrouter" already exists` | |
| 429 | `VALIDATION_ERROR` | `Tenant AI limit of 60 requests/minute exceeded; retry in 17s` | Per-minute budget. |
| 429 | `VALIDATION_ERROR` | `Tenant AI token budget of 1000000/24h is used up; retry in 5400s` | Token budget. |
| 503 | `SERVICE_UNAVAILABLE` | `All AI providers failed: anthropic/claude-sonnet-5-5: anthropic error 529: Overloaded` | Every route failed with a fallback-worthy error. |
| 503 | `SERVICE_UNAVAILABLE` | `Tenant AI providers (TENANT_SECRET_KEY is not configured) is unavailable` | |

The quota `429` responses have no `retry-after` header; the wait is in the
message.

## Limits

| Limit | Default | Setting |
| --- | --- | --- |
| AI requests per tenant per minute | 60 | `aiRequestsPerMinute`, `TENANT_DEFAULT_AI_REQUESTS_PER_MINUTE` |
| Tokens per tenant per 24 hours | 1000000 (`0` = no cap) | `aiTokensPerDay`, `TENANT_DEFAULT_AI_TOKENS_PER_DAY` |
| Provider call timeout | 120 s | `AI_REQUEST_TIMEOUT_MS` |
| `fallbackModels` | 5 | fixed |
| `messages` | 500 | fixed |

Every chat request counts one AI request when it starts, whether or not it
succeeds; fallback attempts within it do not count again. Tokens are added
after each successful provider call. A request is refused once the token
window is used up; one request can go over the budget. Details in
[Usage and limits](usage-and-limits.md).

## Related

- [Workflows](workflows.md)
- [Tenants](tenants.md)
- [Usage and limits](usage-and-limits.md)
- [Services](services.md)
- [API reference](api-reference.md)
