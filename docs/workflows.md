# Workflows

A workflow is a small program written as data: a set of steps (`llm`, `http`,
`email`, `transform`) with dependencies between them, run by the hub's worker
on demand or on a cron schedule. Steps pass data to each other through
templates. There is no code evaluation.

Use workflows when a job combines model calls, HTTP calls and emails, should
retry on its own, and should run without your server staying connected.

## Concepts

| Thing | What it is |
| --- | --- |
| Workflow | A named definition stored per tenant, with an optional schedule. Names are unique within the tenant. |
| Definition | `{steps, output?}`. Validated on save. |
| Step | One unit of work with an `id`, a `type` and type-specific fields. |
| `needs` | The steps that must finish before this one starts. Steps without `needs` start at once; independent steps run in parallel. |
| Run | One execution, with its `input`, the state of every step and the final `output`. A run keeps a copy of the definition it started with. |
| Version | Starts at 1 and goes up by one each time the definition changes. Each run records the version it used. |

## Example

```json
{
  "steps": [
    { "id": "summarize", "type": "llm", "model": "anthropic/claude-sonnet-5-5",
      "prompt": "Summarize this ticket in two sentences: {{ input.text }}" },
    { "id": "classify", "type": "llm", "needs": ["summarize"], "json": true,
      "prompt": "Return {\"urgent\": true or false} for: {{ steps.summarize.output.text }}" },
    { "id": "hook", "type": "http", "needs": ["classify"], "url": "https://example.com/hooks/tickets",
      "body": { "summary": "{{ steps.summarize.output.text }}", "urgent": "{{ steps.classify.output.json.urgent }}" },
      "retries": 2 },
    { "id": "notify", "type": "email", "needs": ["summarize", "classify"],
      "when": "{{ steps.classify.output.json.urgent }}",
      "from": "alerts@acme.com", "to": "{{ input.notify }}",
      "subject": "Urgent ticket", "text": "{{ steps.summarize.output.text }}" }
  ],
  "output": { "summary": "{{ steps.summarize.output.text }}", "urgent": "{{ steps.classify.output.json.urgent }}" }
}
```

## Definition

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `steps` | array of 1 to 50 steps | yes | The steps. |
| `output` | any JSON value | no | Template for the run's output. Without it, the output is an object of every step's output by step id. |

No other top-level fields are allowed.

### Fields of every step

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `id` | string: lowercase letter, then up to 63 lowercase letters, digits or `_` | yes | | Unique within the definition. |
| `type` | `llm`, `http`, `email`, `transform` | yes | | Step type. |
| `name` | string, up to 200 chars | no | | Label only. |
| `needs` | array of up to 20 step ids | no | `[]` | Steps that must finish first. |
| `when` | template string, up to 1000 chars | no | | The step runs only when this renders truthy. See [Conditions](#conditions). |
| `retries` | integer 0 to 5 | no | `0` | Extra attempts after a retryable failure. |
| `timeoutMs` | integer 1000 to 600000 | no | `120000` | Time limit of one attempt. |
| `continueOnError` | boolean | no | `false` | When the step fails, the run can still succeed and steps that need it still run. |

Each step type rejects fields it does not know.

### `llm`

Calls the [AI gateway](ai-gateway.md) with the tenant's routing, fallback,
quotas and metering.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `model` | string, 1 to 256 chars | no | `AI_DEFAULT_MODEL` | Same model names as the gateway. |
| `fallbackModels` | array of up to 5 strings | no | | Same as the gateway. |
| `prompt` | string | one of `prompt`/`messages` | | One user message. Templated. |
| `messages` | array of up to 200 `{role, content}` | one of `prompt`/`messages` | | `role` is `user` or `assistant`. `content` is templated. |
| `system` | string | no | | System instruction. Templated. |
| `maxTokens` | integer 1 to 200000 | no | `1024` | |
| `temperature` | number 0 to 2 | no | provider default | |
| `json` | boolean | no | `false` | Ask for JSON and parse it. If the text is not valid JSON, the attempt fails with `Model did not return valid JSON` (retryable). |

`topP` and `stop` are not available in steps.

Output:

```json
{ "text": "...", "json": { "urgent": true }, "model": "claude-sonnet-5-5", "provider": "anthropic-main", "usage": { "inputTokens": 40, "outputTokens": 9 } }
```

`json` is present only with `json: true`. `provider` is the provider name
(tenant provider name, or the type for platform providers).

### `http`

Sends one HTTP request.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `url` | string, up to 4096 chars | yes | | Target URL. Templated. |
| `method` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | no | `POST` | |
| `headers` | object of string to string | no | | Extra headers. Values are templated. Names are lowercased and override the defaults below. |
| `body` | any | no | | A string is sent as is. Any other value is sent as JSON with `content-type: application/json` (unless you set one). Not sent with `GET`. |

The hub always sends `user-agent: rinci-hub-workflow/1`,
`x-hub-run-id`, `x-hub-workflow-id`, `x-hub-tenant-id` and, when the run
started from an API request, `x-request-id`.

Output:

```json
{ "status": 200, "contentType": "application/json", "body": { "ok": true } }
```

`body` is parsed as JSON when the response content type contains `json`,
otherwise it is the text.

Rules:

- A status of 300 or more fails the step. `429` and `5xx` are retryable;
  other statuses are not. Redirects are not followed, so a `3xx` fails the
  step.
- A network error or timeout is retryable.
- A response body over 1 MB fails the step (not retryable).
- Tenants other than the default one may only call public addresses (no
  loopback, private, link-local or `.local`/`.internal` hosts).

### `email`

Queues an email through the tenant's [email](email.md) policy and providers,
like `POST /api/emails/send`.

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `to` | string, up to 4096 chars | yes | | Recipient. Templated. |
| `subject` | string, 1 to 998 chars | yes, unless `template` | | Templated. |
| `text` | string | one of `text`/`html`, unless `template` | | Plain text. Templated. |
| `html` | string | one of `text`/`html`, unless `template` | | HTML. Used instead of `text` when both are set. Templated. |
| `from` | string, 1 to 320 chars | no | Provider sender | Templated. |
| `template` | string, 1 to 128 chars | no | | An [email template](email-templates.md) id or slug of the tenant, instead of `subject`, `text` and `html`. Templated. |
| `variables` | object | no | | Values for `template`. Only with `template`. Templated first, then passed to the email template. |

With `template`, the workflow expressions in `variables` are resolved first,
then the email template is rendered with them (see
[Email templates](email-templates.md#workflows)):

```json
{"id": "notify", "type": "email", "to": "{{ input.email }}", "template": "welcome",
 "variables": {"name": "{{ input.name }}", "action_url": "{{ steps.link.output.body.url }}"}}
```

A template that does not exist or a missing required variable fails the step
without retry. The template is rendered when the step runs, so an edit made
after that does not change the queued email.

Output: `{"queued": true, "id": "wf_<runId>_<stepId>"}`, plus
`"template": {"id", "slug", "version"}` when a template was used. The step succeeds
once the email is queued; delivery happens afterwards. The queue job id is
fixed per run and step, so a retried step does not queue the email twice
while the earlier job is still kept by the queue.

The sender-domain rule and the tenant's email budget apply as for API
sends. A refused sender fails the step without retry; an exhausted
email budget (`429`) is retryable.

### `transform`

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `value` | any | yes | Rendered with templates. The result is the step's output. |

Use it to reshape data or pick fields for later steps.

## Templates

A template is `{{ path }}` inside any string of a step (except the control
fields `id`, `name`, `type`, `needs`, `retries`, `timeoutMs`,
`continueOnError`) or of `output`. Object keys are not templated.

| Root | Contains |
| --- | --- |
| `input` | The run's input object. |
| `steps.<id>` | `{status, output, error}` of a finished step. |
| `run` | `{id, workflowId, trigger}`. `trigger` is `api` or `schedule`. |

Path syntax: property names joined by `.`, and array indexes in brackets,
for example `steps.fetch.output.body.items[0].id`. Nothing else is evaluated.

| Template | Result |
| --- | --- |
| `"{{ input.user }}"` (the whole string is one expression) | The raw value, keeping its type (object, number, boolean). `null` when missing. |
| `"Hello {{ input.user.name }}!"` | A string. Objects and arrays are written as JSON; missing values and `null` become an empty string. |

Validation checks every template: the root must be `input`, `steps` or
`run`, a referenced step must exist, and a step may only read steps it
depends on through `needs` (directly or through other steps). `output` may
read any step.

## Conditions

`when` is rendered with the same templates. The step is **skipped** when the
result is `false`, `0`, `null`, missing, or a string that is empty or (after
trimming, any case) `false`, `0`, `null`, `undefined` or `no`. Anything else
runs the step. If `when` cannot be rendered, the step fails.

Skipped steps count as finished: steps that need them still run. Use `when`
to branch.

## Execution

- Steps whose `needs` have all finished start together, at most 8 at a time.
- A step whose dependency **failed** (without `continueOnError`) is skipped
  with the error `Dependency "<id>" failed`.
- A failed attempt is retried when it is retryable and `retries` allows it.
  Retryable: network errors, timeouts, HTTP `429` and `5xx` from `http`
  steps, hub `429` (quota) and `503` errors (for example "All AI providers
  failed"), and invalid JSON from an `llm` step with `json: true`. Other
  errors (for example a `400` from the AI gateway or a refused sender) are
  not retried. The wait between
  attempts is 1 s, 2 s, 4 s and so on, at most 30 s.
- A step's output may be at most 512 KB (as JSON). A larger output fails the
  step.
- A run may take at most `WORKFLOW_MAX_RUN_MS` (default 15 minutes) from its
  first start. When the limit is reached, running steps fail, steps not yet
  started do not run, and the run fails with `Run exceeded its time limit of 900000ms`.
- The run **succeeds** when no step failed without `continueOnError`.
  Otherwise it **fails** with `Step "<id>" failed: <error>`. The `output`
  template is rendered in both cases; a rendering error fails the run.
- Step states are saved as they change. If a worker stops, the queue retries
  the job (up to 3 attempts) and the run continues: finished steps are not
  run again, and a step that was running starts over.
- Runs use the tenant's quotas and policies like API calls. `llm` steps are
  metered as `ai` usage (with the run id as reference), and every finished
  run is metered as one `workflow` record.

## Endpoints

Reading needs the `user` or `workflows:run` scope. Creating, updating and
deleting also need the tenant `admin` role. Starting and cancelling runs need
the `workflows:run` scope, or a dashboard session of a tenant admin.

### Validate

`POST /api/workflows/validate` with `{"definition": {...}}` checks a
definition without saving it. It always answers `200`.

```json
{ "ok": false, "errors": ["Step \"notify\": \"{{ steps.classify.output.json }}\" reads step \"classify\", which is not in its needs"], "order": [] }
```

`order` is the step order that respects `needs` when `ok` is `true`.

### Create

`POST /api/workflows`

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `name` | string, 1 to 100 chars (trimmed) | yes | | Unique within the tenant. |
| `description` | string, up to 2000 chars | no | `null` | |
| `definition` | object | yes | | See [Definition](#definition). |
| `enabled` | boolean | no | `true` | Disabled workflows cannot be started and their schedule does not fire. |
| `schedule` | object or `null` | no | `null` | See [Schedules](#schedules). |

```bash
curl -X POST "$HUB_URL/api/workflows" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "name": "daily-digest",
    "description": "Summarize yesterday and mail it",
    "definition": {
      "steps": [
        {"id": "fetch", "type": "http", "method": "GET", "url": "https://example.com/api/yesterday"},
        {"id": "digest", "type": "llm", "needs": ["fetch"], "prompt": "Write a short digest of: {{ steps.fetch.output.body }}"},
        {"id": "send", "type": "email", "needs": ["digest"], "from": "digest@acme.com", "to": "{{ input.to }}", "subject": "Daily digest", "text": "{{ steps.digest.output.text }}"}
      ]
    },
    "schedule": {"cron": "0 7 * * 1-5", "timezone": "Europe/Lisbon", "input": {"to": "team@acme.com"}}
  }'
```

Response, the workflow object:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string (UUID) | |
| `name`, `description` | string, string or `null` | |
| `definition` | object | As saved. |
| `enabled` | boolean | |
| `schedule` | object or `null` | |
| `version` | number | |
| `createdAt`, `updatedAt` | string | |

### List, read, update, delete

| Method | Path | What |
| --- | --- | --- |
| GET | `/api/workflows` | `{"workflows": [...]}`, sorted by name. |
| GET | `/api/workflows/:id` | One workflow. |
| PATCH | `/api/workflows/:id` | Change `name`, `description` (or `null`), `definition`, `enabled`, `schedule` (or `null`). Only sent fields change. A new `definition` raises `version` by 1. |
| DELETE | `/api/workflows/:id` | Deletes the workflow, its schedule and all its runs. Response `{"deleted": true}`. |

Runs that already started keep the definition they started with.

### Start a run

`POST /api/workflows/:id/runs`

| Field | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `input` | object | no | `{}` | Available as `input` in templates. |
| `waitMs` | integer 0 to 120000 | no | `0` | Wait up to this long for the run to finish before answering. |

```bash
curl -X POST "$HUB_URL/api/workflows/c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f/runs" \
  -H "Authorization: Bearer $HUB_API_KEY" -H "Content-Type: application/json" \
  -d '{"input": {"text": "Printer on floor 3 is on fire", "notify": "ops@acme.com"}, "waitMs": 0}'
```

```json
{
  "id": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "workflowId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
  "workflowVersion": 3,
  "status": "queued",
  "trigger": "api",
  "input": { "text": "Printer on floor 3 is on fire", "notify": "ops@acme.com" },
  "steps": {},
  "output": null,
  "error": null,
  "createdAt": "2026-12-11T13:00:00.000Z",
  "startedAt": null,
  "finishedAt": null
}
```

With `waitMs`, the hub checks the run every 300 ms and answers as soon as it
is `succeeded`, `failed` or `cancelled`, or when the time is up (with the
latest state). A disabled workflow gives `400 Workflow is disabled`.

### Run object

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string (UUID) | Run id. |
| `workflowId` | string | |
| `workflowVersion` | number | Version the run uses. |
| `status` | `queued`, `running`, `succeeded`, `failed`, `cancelled` | |
| `trigger` | string | `api` or `schedule`. |
| `input` | object | |
| `steps` | object of step id to step state | Steps that have started or finished. |
| `output` | any or `null` | Final output. |
| `error` | string or `null` | Why the run failed or was cancelled. |
| `createdAt`, `startedAt`, `finishedAt` | string or `null` | |

| Step state field | Meaning |
| --- | --- |
| `status` | `running`, `succeeded`, `failed` or `skipped` (`pending` exists in the schema but is not written). |
| `output` | The step's output, when it succeeded. |
| `error` | Why it failed or was skipped. |
| `attempts` | Attempts made. |
| `startedAt`, `finishedAt`, `durationMs` | Timing. |

### List and read runs

| Method | Path | What |
| --- | --- | --- |
| GET | `/api/workflows/runs?limit=50` | Recent runs of every workflow, newest first. |
| GET | `/api/workflows/:id/runs?limit=50` | Runs of one workflow, newest first. |
| GET | `/api/workflows/runs/:runId` | One run. |

`limit` is 1 to 200, default 50. There is no cursor; use `limit`.

### Cancel a run

`POST /api/workflows/runs/:runId/cancel` answers `{"cancelled": true}` when
the run was `queued` or `running`, and `{"cancelled": false}` when it had
already finished. A queued run is removed from the queue. A running run is
stopped within about 2 seconds: running steps are aborted and the run ends
`cancelled` with the error `Run cancelled`.

## Schedules

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `cron` | string with 5 or 6 fields | yes | Cron pattern. With 6 fields the first is seconds [unverified: BullMQ's cron parser decides the 6-field meaning]. |
| `timezone` | IANA zone name, up to 64 chars | no | Zone for the pattern. Without it the worker's zone is used [unverified: BullMQ default]. |
| `input` | object | no | The `input` of scheduled runs. |

- The schedule is created when a workflow with a schedule is created, and is
  updated when `schedule` or `enabled` changes.
- Setting `schedule: null`, disabling the workflow or deleting it removes the
  schedule.
- Each firing creates a run with `trigger: "schedule"`, acting as the user who
  created the workflow. If the workflow is gone or disabled at that time,
  nothing runs.
- A pattern the queue cannot parse gives `400 Invalid schedule: ...`. On
  create the workflow is then not kept. On update the other changes are
  already saved when this error is returned.

## Errors

| Status | `code` | `message` (example) | Why |
| --- | --- | --- | --- |
| 400 | `VALIDATION_ERROR` | `Invalid workflow definition: steps.0.id: Step ids use lowercase letters, digits and '_' and start with a letter` | Definition problems on create or update. |
| 400 | `VALIDATION_ERROR` | `Invalid workflow definition: Steps form a cycle: a, b` | |
| 400 | `VALIDATION_ERROR` | `Invalid schedule: ...` | |
| 400 | `VALIDATION_ERROR` | `Workflow is disabled` | Starting a disabled workflow. |
| 400 | `VALIDATION_ERROR` | (validation details) | Bad cron field count, unknown timezone, `waitMs` out of range, ids that are not UUIDs. |
| 403 | `FORBIDDEN` | `Missing required scope: workflows:run` | |
| 403 | `FORBIDDEN` | `Tenant admin role required` | Create, update or delete by a member. |
| 404 | `NOT_FOUND` | `Workflow not found`, `Workflow run not found` | |
| 409 | `CONFLICT` | `A workflow named "daily-digest" already exists` | |
| 500 | `QUEUE_ERROR` | (queue error) | The run could not be queued; it is marked `cancelled`. |

Step failures do not produce HTTP errors; they are in the run's `steps` and
`error`.

## Limits

| Limit | Value |
| --- | --- |
| Steps per definition | 50 |
| `needs` per step | 20 |
| Steps running at once in a run | 8 |
| Step `retries` | 0 to 5 |
| Step `timeoutMs` | 1 s to 10 min (default 2 min) |
| Step output | 512 KB |
| `http` response body | 1 MB |
| Run time | `WORKFLOW_MAX_RUN_MS` (default 15 min) |
| `waitMs` | 120 s |
| Runs listed per call | 200 |
| Runs processed at once per worker | `WORKFLOW_CONCURRENCY` (default 5) |

Workflow runs also count against the tenant's AI and email budgets. See
[Usage and limits](usage-and-limits.md).

## Related

- [AI gateway](ai-gateway.md)
- [Email](email.md)
- [Usage and limits](usage-and-limits.md)
- [API reference](api-reference.md)
