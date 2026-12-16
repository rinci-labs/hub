# Email templates

An email template is a stored subject, HTML body and optional plain-text body
with `{{ variables }}` in them. Write it once, then send it by its slug with
the values:

```bash
curl -X POST "$HUB_URL/api/emails" \
  -H "Authorization: Bearer $HUB_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "from": "Acme <hello@acme.com>",
    "to": "ada@example.org",
    "template": { "id": "welcome", "variables": { "name": "Ada", "action_url": "https://acme.com/start" } }
  }'
```

Templates belong to a tenant. Every tenant has its own set, and a template of
another tenant is never found. Manage them in the dashboard under
**Email > Email templates**, or with the [routes below](#routes).

## Syntax

The syntax is the one [workflows](workflows.md#templates) use: property
access only. Nothing is evaluated, so a template can never run code.

| Write | Gives |
| --- | --- |
| `{{ name }}` | The value of `name`. |
| `{{ user.first_name }}` | A nested property. |
| `{{ items[0].title }}` | An array item, then a property. |
| `{{{ items_html }}}` | The value inserted as HTML, not escaped. HTML only. |

A path starts with a letter or `_` and continues with `.name` or `[index]`
parts. Anything else, such as `{{ a + b }}` or `{{ user.name() }}`, is
refused when you save the template (`400`).

Values are turned into text like this:

| Value | Text |
| --- | --- |
| string | as is |
| number, boolean | `42`, `true` |
| object or array | JSON, for example `{"plan":"pro"}` |
| missing, `null` | empty |

Only the value's own properties are read. `{{ constructor }}`,
`{{ __proto__ }}` and `{{ name.length }}` on a string give an empty string.

A value is inserted once. If a value itself contains `{{ ... }}`, that text is
kept as it is and is not rendered again.

## Escaping

| Part | `{{ x }}` | `{{{ x }}}` |
| --- | --- | --- |
| HTML | HTML-escaped (`<`, `>`, `&`, `"` and `'`) | inserted as is |
| Subject | as is | refused when saving |
| Text | as is | refused when saving |

Use `{{{ x }}}` only for HTML you built yourself on your server, with any
user input in it already escaped. A value from a user in `{{{ }}}` can add
links, forms or tracking images to your email.

`{{ x }}` inside an attribute, such as `href="{{ url }}"`, is escaped too, but
the hub does not check what the URL is. Pass only URLs you made.

Line breaks in values are replaced by spaces in the rendered subject, so a
value cannot add an email header.

## Variables

A template declares the variables it uses. Each has:

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | path, up to 128 chars | For example `name` or `user.first_name`. |
| `required` | boolean | When `true`, a send without it fails. |
| `description` | string, optional | For people editing the template. |
| `sample` | string, optional | Used by the preview and the dashboard's test send. |

Undeclared variables still render; they are empty when not given. Declaring
them makes them show up in the dashboard and lets you mark them required.

### Required variables

A required variable that is missing, `null`, or a string with only spaces
makes the send fail with `422`:

```json
{
  "error": "UNPROCESSABLE",
  "code": "UNPROCESSABLE",
  "message": "Missing required template variables: name, action_url",
  "missing": ["name", "action_url"],
  "timestamp": "2026-12-15T10:00:00.000Z",
  "path": "/api/emails"
}
```

Nothing is queued in that case. `0` and `false` count as given.

### Automatic variables

These are always available. Templates cannot declare them, and values you
send under `tenant`, `email` or `now` are replaced by them.

| Variable | Value |
| --- | --- |
| `{{ tenant.name }}` | The tenant's name. |
| `{{ email.to }}` | The recipient. Several recipients are joined with `, `. |
| `{{ now.date }}` | Today in UTC, `YYYY-MM-DD`. |

## Plain text

When the template's text is empty, the hub makes a plain-text version from
the rendered HTML: tags are removed, paragraphs, headings and table rows
become line breaks, list items start with `- `, and a link becomes
`label (https://...)`. The dashboard's **Generate from HTML** button fills
the text field with this version so you can edit it.

## Sending with a template

### POST /api/emails

Send `template` instead of `subject`, `html` and `text`:

| Field | Type | Meaning |
| --- | --- | --- |
| `template.id` | string | The template's id or slug. |
| `template.variables` | object, up to 64 KB as JSON | The values. Optional. |

Every other field (`from`, `to`, `tags` and so on) works as in
[Email](email.md#post-apiemails-resend-compatible). Sending `template`
together with `subject`, `html` or `text` is a `400`.

### POST /api/emails/send

The hub's own format takes the same `template` object instead of `subject`
and `body`:

```json
{ "to": "ada@example.org", "template": { "id": "password-reset", "variables": { "reset_url": "https://acme.com/r/abc" } } }
```

### What is queued

The template is rendered when the request arrives. The queued job holds the
rendered subject, HTML and text. Editing or deleting the template later does
not change emails that are already queued, and a retry sends the same
content.

The email event records which template was used, in
`metadata.template`: `{ "id": "...", "slug": "welcome", "version": 3 }`.
`version` starts at 1 and goes up by one on every update.

The tenant's sender-domain rule, email budget and providers apply as for any
other send.

### Workflows

The workflow `email` step takes `template` and `variables` instead of
`subject`, `text` and `html`:

```json
{
  "id": "notify",
  "type": "email",
  "to": "{{ input.email }}",
  "template": "order-shipped",
  "variables": { "name": "{{ input.name }}", "order": "{{ steps.fetch.output.body }}" }
}
```

Workflow expressions in `variables` (`{{ input... }}`, `{{ steps... }}`,
`{{ run... }}`) are resolved first. The step then renders the email template
with the result. A missing template or a missing required variable fails the
step without retrying. See [Workflows](workflows.md#email).

## Starter library

The hub ships these templates. They are not stored: copy one into the tenant
(`POST /api/templates/library/:key`, or **New template > From library** in
the dashboard) and edit the copy.

| Key | Use |
| --- | --- |
| `welcome` | Greets a new user, with a button. |
| `verify-email` | Confirm an email address with a link. |
| `password-reset` | A link to choose a new password. |
| `sign-in-code` | A one-time code (OTP). |
| `magic-link` | A one-click sign-in link. |
| `invitation` | Invite someone to a team. |
| `receipt` | A payment receipt. Line items come as ready-made table rows in `{{{ items_html }}}` and as text in `items_text`. |
| `notification` | A short message with a button. |
| `announcement` | News for your users, with a button. |

They use tables and inline styles, are at most 600px wide, and load no
images, fonts, CSS or scripts. They use neutral colours and
`{{ tenant.name }}` rather than a brand. [unverified: rendering has not been
checked in specific mail clients.]

The copy gets the library key as its slug. When that slug is taken, `-2`,
`-3` and so on is added.

## Routes

Reading and rendering: any tenant member signed in to the dashboard, or an API
key with the `user` or `emails:send` scope. Changing: the `user` scope and a
tenant `admin` or `owner` (or a platform admin), as for tenant email
providers.

| Method | Path | Who | Does |
| --- | --- | --- | --- |
| GET | `/api/templates` | read | List the tenant's templates. |
| POST | `/api/templates` | change | Create a template. |
| GET | `/api/templates/:idOrSlug` | read | One template. |
| PATCH | `/api/templates/:id` | change | Update fields; `version` goes up by one. |
| DELETE | `/api/templates/:id` | change | Delete. |
| POST | `/api/templates/:id/duplicate` | change | Copy under the slug `<slug>-copy` (or `-copy-2` and so on) and the name `<name> (copy)`. |
| POST | `/api/templates/:idOrSlug/render` | read | Render with `{ "variables": {...}, "to": "...", "strict": true }`. |
| POST | `/api/templates/preview` | read | Render unsaved content. |
| GET | `/api/templates/library` | read | The starter templates. |
| POST | `/api/templates/library/:key` | change | Copy a starter template into the tenant. |
| GET | `/api/template-folders` | read | List the tenant's [folders](#folders) with their template counts. |
| POST | `/api/template-folders` | change | Create a folder: `{ "name": "Billing" }`. |
| PATCH | `/api/template-folders/:id` | change | Rename a folder. |
| DELETE | `/api/template-folders/:id` | change | Delete a folder; its templates are kept. |

`PATCH`, `DELETE` and `duplicate` also accept the slug in place of the id.

### Create

```json
{
  "slug": "order-shipped",
  "name": "Order shipped",
  "description": "Sent when an order leaves the warehouse",
  "subject": "Order {{ order.id }} is on its way",
  "html": "<p>Hi {{ name }}, order {{ order.id }} has shipped.</p>",
  "text": null,
  "variables": [
    { "name": "name", "required": true, "sample": "Ada" },
    { "name": "order.id", "required": true, "sample": "1042" }
  ]
}
```

The answer is the template with `id`, `version`, `createdAt`, `updatedAt` and
`updatedBy` (the user id of the last change), and `folderId`. A slug already
used in the tenant answers `409`. The slugs `library` and `preview` are
reserved.

### Folders

Folders group templates in the dashboard and in `GET /api/templates`
(`folderId` on each template). They are one level deep, and a template is in
at most one folder. They only organize: sending still uses the template's id
or slug, and moving a template never changes what is sent.

- Create a template in a folder with `"folderId"` in the create body.
- Move one with `PATCH /api/templates/:id` and `{ "folderId": "<folder id>" }`,
  or `null` to take it out of its folder. A request that only moves the
  template keeps its `version` and `updatedAt`. With other fields it is a
  normal update.
- A `folderId` that is not a folder of the tenant answers `400`.
- `duplicate` puts the copy in the same folder. Starter templates are copied
  with no folder.
- Folder names are 1 to 100 characters and unique in the tenant (`409`
  otherwise). A tenant can have up to 200 folders.
- Deleting a folder keeps its templates; they end up in no folder.

In the dashboard, the folder list sits beside the table (above it on narrow
screens), with a search box over the table. A new template, blank or from the
library, goes into the folder that is open.

### Render

`POST /api/templates/welcome/render`:

```json
{ "variables": { "name": "Ada" }, "to": "ada@example.org" }
```

```json
{ "subject": "Welcome to Acme", "html": "<!DOCTYPE html>...", "text": "Welcome, Ada...", "missing": [] }
```

A missing required variable answers `422` with `missing`. With
`"strict": false` it answers `200` and lists them in `missing` instead.

### Preview

`POST /api/templates/preview` takes `subject`, `html`, `text` and
`variables` (the declarations) like create, plus optional `values` and `to`.
Without `values` it uses the samples. It never answers `422`; missing
required variables are listed in `missing`. The dashboard editor uses it for
its live preview.

## Limits

| Limit | Value |
| --- | --- |
| Slug | `^[a-z0-9][a-z0-9-]{0,63}$`, unique in the tenant |
| Name | 200 characters |
| Subject | 300 characters (998 after rendering) |
| HTML | 200 KB (UTF-8) |
| Text | 100 KB (UTF-8) |
| Declared variables | 50 |
| Variables in a render or send | 64 KB as JSON |
| Rendered HTML or text | 500000 characters |
| Folder name | 100 characters, unique in the tenant |
| Folders | 200 per tenant |

Larger rendered output answers `400`.

## Errors

| Status | `code` | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Bad slug, bad `{{ }}` syntax, a limit, or `template` sent together with `subject`, `html` or `text`. |
| 403 | `FORBIDDEN` | Missing scope, or a member trying to change a template. |
| 404 | `NOT_FOUND` | No template with that id or slug in the tenant. |
| 409 | `CONFLICT` | The slug is taken. |
| 422 | `UNPROCESSABLE` | Required variables are missing. The body lists them in `missing`. |

## Related

- [Email](email.md)
- [Workflows](workflows.md)
- [API reference](api-reference.md)
