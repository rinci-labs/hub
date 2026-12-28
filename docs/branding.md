# Branding

Change the dashboard's name, logo, colours, corners and landing page without
rebuilding anything, in one of two ways:

- **In the dashboard:** Settings > Branding, for platform admins. See
  [Settings in the dashboard](#settings-in-the-dashboard).
- **With a file:** `branding.json` on the web server, read every time a page
  loads. The example file is `branding/branding.example.json`.

Both can be used together: what is set in Settings wins, field by field, over
the file, and the file wins over the built-in defaults. The code is
`apps/dashboard/src/branding.ts`.

## Settings in the dashboard

Settings > Branding (platform admins, signed in) sets:

| Field | Notes |
| --- | --- |
| Name | Tab title, sidebar and sign-in page. 60 characters. |
| Tagline | Under the name in the sidebar. 80 characters. |
| Icon | Square image for the sidebar, header and browser tab (`markUrl`). |
| Logo | Wide image for the sign-in page (`logoUrl`). |
| Accent colour | `colors.signal`: buttons, links and highlights. Hex. |
| Landing page | Show it to signed-out visitors, hide it (open on sign-in), or follow the default. |
| Corners | Sharp, soft or round, or the default. |

Images are uploaded in the browser and stored in the database as data URLs:
PNG, JPEG, WebP, GIF or SVG, up to 256 KB each. An empty field, or **Use
default**, follows `branding.json` or the built-in default. A preview shows
the result before saving. Saving reloads the page so every part of the
dashboard uses the new look. **Reset all** removes everything set here.

How it works:

1. The value is stored in the `platform_settings` table under the key
   `branding`. `PUT /api/settings/branding` replaces it as a whole.
2. `GET /api/branding` serves it to everyone, without sign-in, because the
   sign-in page needs it. It holds nothing secret.
3. When it opens, the dashboard fetches `/branding/branding.json` and
   `GET /api/branding` at the same time and lays the API value over the file.
   The result is kept in the browser: the next visit shows it at once and
   applies a change as soon as the fetch brings one. A first visit waits up to
   0.6 seconds for it. If the API does not answer, the look of the last visit
   is used, or the file and the defaults on a first visit.

The API accepts the fields of `branding.json` except `footer`; Settings shows
the ones in the table above, and keeps the others that were set through the
API. Image URLs may also be `https` URLs or paths on the dashboard's site.
Values that fail the checks (a non-image data URL, a colour with other CSS in
it) answer `400`. The dashboard checks them again before use.

This does not change the names in emails or the OpenAPI title; see
[Fixed in code](#fixed-in-code).

Some names and texts are fixed when the image is built, or in the API code.
They are listed at the end: [Fixed at build time](#fixed-at-build-time) and
[Fixed in code](#fixed-in-code).

## Quick start (Docker Compose)

```bash
cp branding/branding.example.json branding/branding.json
# edit branding/branding.json, add branding/logo.svg and branding/mark.svg
# then reload the dashboard
```

How it gets to the browser:

1. `compose.yaml` mounts the `branding/` folder next to it into the `web`
   container, read-only, at `/srv/branding`.
2. Caddy serves that folder at `/branding/` with `Cache-Control: no-cache`,
   so edits show up on the next reload. A missing file is a `404`, not the
   app's HTML (`deploy/Caddyfile`).
3. When it opens, the dashboard fetches `/branding/branding.json` from its own
   origin.
4. It merges the file over the defaults and applies it: CSS colour and
   radius variables, `color-scheme`, the tab title and the favicon.

Your `branding/` files are ignored by git (`.gitignore` keeps only the
example), so `git pull` never overwrites them.

## Rules

- **Every field is optional.** A missing or invalid field keeps its default.
  One bad field does not discard the others.
- **The whole file falls back to defaults** when it is missing, is not
  valid JSON, is not served with a JSON content type, or takes longer than
  1.5 seconds. Branding never stops the app from starting.
- **Text** is trimmed and cut to the length in the table. An empty string
  counts as missing.
- **URLs** (`logoUrl`, `markUrl`, `footer.url`, `footer.sourceUrl`) must be
  either a path on the same site that starts with a single `/` (for example
  `/branding/logo.svg`), or an absolute `http://` or `https://` URL.
  `logoUrl` and `markUrl` may also be a base64 image data URL
  (`data:image/png;base64,...`; PNG, JPEG, WebP, GIF or SVG), which is how
  Settings stores uploads. Anything else is ignored: protocol-relative
  `//host` URLs, `javascript:` URLs, other `data:` URLs, and values
  containing a backslash, whitespace or control characters.
- **`null`** hides a URL-type field or the footer label (where the table
  says so). It is different from leaving the field out, which keeps the
  default.
- **Colours** must be hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) or a CSS
  function: `rgb()`, `rgba()`, `hsl()`, `hsla()`, `oklch()`, `oklab()`.
  Named colours (`red`) and `var(...)` are ignored.

## Field reference

| Field | Type | Default | Limit | What it changes |
| --- | --- | --- | --- | --- |
| `name` | string | `Rinci Hub` | 60 characters | Product name: tab titles, sidebar, sign-in page, docs header, landing header, and the subject of the dashboard's test email. |
| `tagline` | string | `Email, AI and workflows` | 80 characters | Short line under the name in the sidebar. |
| `logoUrl` | URL or `null` | `null` | URL rules | Wide logo on the sign-in page, shown instead of the wordmark. |
| `markUrl` | URL or `null` | `null` | URL rules | Square mark in the header, sidebar, loading screen, landing and docs header. Also replaces the browser tab icon and the Apple touch icon. |
| `scheme` | `"dark"` or `"light"` | `"dark"` | | Tells the browser which form controls and scrollbars to draw. Set `"light"` when `ink` is a light colour. |
| `colors` | object | see [Colours](#colours) | | The seven brand colours. |
| `corners` | `"sharp"`, `"soft"` or `"round"` | `"soft"` | | Corner radius scale. `sharp` sets every radius to 0; `round` uses 6 px to 26 px and fully round pills. |
| `asciiArt` | boolean | `true` | | `false` hides the animated ASCII mark behind the landing hero and the sign-in page. |
| `dashboardUrl` | `http(s)` address or `null` | `null` | URL rules, no path | Set it when the dashboard is on another address. This one then shows only the landing page and the docs, and links to sign-in, invitations and dashboard pages lead there. See [Public pages only](#public-pages-only). |
| `landing.enabled` | boolean | `true` (`false` in the self-hosted `hub-web` image, see [Landing page default](#landing-page-default)) | | `false` removes the landing page: signed-out visitors go straight to sign-in. `true` shows it. |
| `landing.headline` | string | `One API for email, AI and` | 80 characters | First part of the hero headline. |
| `landing.headlineAccent` | string | `workflows.` | 40 characters | Last words of the headline, drawn in the `signal` colour. If you set `headline` but not `headlineAccent`, the accent is empty. Set it to `""` to have no accent. |
| `landing.subtext` | string | `Send email, call AI models and run multi-step workflows through one key. Every tenant isolated, every call metered.` | 240 characters | Paragraph under the headline. |
| `footer.label` | string or `null` | `RINCI` | 40 characters | Small text at the bottom left of the landing page. A link when `footer.url` is set, plain text otherwise. `null` hides it. |
| `footer.url` | URL or `null` | `https://rin.ci` | URL rules | Target of `footer.label`. |
| `footer.sourceUrl` | URL or `null` | `https://github.com/rinci-labs/hub` | URL rules | The landing page's "Source" link. The docs pages also use it to link to repository files, as `{sourceUrl}/blob/main/<path>`. `null` hides the link. |

### The default mark

The stock RINCI pixel logo and wordmark only appear while the install looks
like the default: `name` is `Rinci Hub` and neither `logoUrl` nor `markUrl`
is set. A renamed install without a `markUrl` shows the first letter of
`name` on a square in the `signal` colour instead. A renamed install without
a `logoUrl` shows that mark next to the name on the sign-in page.

### Colours

| Key | CSS variable | Role | Default |
| --- | --- | --- | --- |
| `ink` | `--rinci-ink` | Page background | `#0a0b0a` |
| `ink2` | `--rinci-ink-2` | Raised background: cards, popovers | `#101210` |
| `paper` | `--rinci-paper` | Main text, primary buttons | `#f4f5f3` |
| `dim` | `--rinci-dim` | Secondary text | `#9aa09a` |
| `faint` | `--rinci-faint` | Labels, hints | `#7f857d` |
| `line` | `--rinci-line` | Borders and hairlines | `#242824` |
| `signal` | `--rinci-signal` | Accent: links, focus rings, success, charts, the headline accent | `#6fbf95` |

[unverified: `ink`, `ink2`, `paper`, `dim` and `signal` defaults come from
the installed `@rinci/brand` package and can change with its version;
`faint` and `line` are set in `apps/dashboard/src/styles.css`.]

Input borders and raised surfaces are mixed from `ink` and `paper`, so they
follow your two base colours, light themes included.

Keep text readable: `paper`, `dim` and `faint` on `ink` should have a
contrast ratio of at least 4.5:1 (WCAG AA for normal text).

## Images

Put image files next to `branding.json` and reference them by path:

| Field | Shape | Suggested file |
| --- | --- | --- |
| `markUrl` | Square. Shown from 16 px to 36 px, with rounded corners. | SVG, or PNG of at least 180 x 180 px |
| `logoUrl` | Wide. Shown at a fixed height on the sign-in page. | SVG, or PNG about 3 to 5 times wider than tall |

The same files are used on dark and light schemes, so pick versions that
work on your `ink` colour.

## Examples

### Rename only

```json
{
  "name": "Acme Hub",
  "tagline": "Messaging for Acme",
  "markUrl": "/branding/mark.svg"
}
```

### Light theme

```json
{
  "name": "Acme Hub",
  "markUrl": "/branding/mark.svg",
  "logoUrl": "/branding/logo.svg",
  "scheme": "light",
  "colors": {
    "ink": "#ffffff",
    "ink2": "#f5f6f8",
    "paper": "#14161a",
    "dim": "#4a5160",
    "faint": "#5f6676",
    "line": "#dde1e7",
    "signal": "#1f6feb"
  },
  "corners": "round",
  "asciiArt": false
}
```

`scheme` must be `"light"` here, or form controls and scrollbars stay dark.
The stylesheet always applies the dark variants of its components and relies
on these colours for contrast [unverified: a light theme has not been
checked visually on every page; review the dashboard after switching].

### Landing page default

The landing page is a public front page for the hosted service. Most
self-hosted installs do not need it, so the two builds differ:

| Build | Landing page when `landing.enabled` is not set |
| --- | --- |
| Hosted dashboard and `bun run build:dashboard` | On |
| Self-hosted `hub-web` image (`apps/dashboard/Dockerfile`) | Off. The image is built with the build argument `VITE_LANDING=off`. Signed-out visitors go straight to sign-in. |

To show the landing page on a self-hosted install, set
`"landing": { "enabled": true }` in `branding.json`. No rebuild is needed.
`branding.example.json` already has `"enabled": true`, so a copy of it turns
the landing page on; set it to `false` or remove the field if you do not
want it.

[unverified: the `VITE_LANDING` build argument was being added to
`apps/dashboard/Dockerfile` and the dashboard code when this was written;
check both before relying on it.]

### Public pages only

To give the public pages an address of their own, serve the `hub-web` image
there with:

```json
{ "dashboardUrl": "https://in.example.com" }
```

That address shows the landing page and the docs, even to someone who is
signed in. `landing.enabled` has no effect there. The image still passes
`/api` on to the API, so a dashboard elsewhere can keep using that address.

### No landing page

For an internal install where everyone should land on sign-in:

```json
{
  "name": "Acme Internal Hub",
  "markUrl": "/branding/mark.svg",
  "landing": { "enabled": false },
  "footer": { "label": null, "url": null, "sourceUrl": null }
}
```

With the landing page off, the site root, sign-in, password reset and
invitation links all open the sign-in or invitation page. The docs pages at
`/#/docs` stay public.

## Other deployments

The dashboard always fetches `/branding/branding.json` from its own origin.

- **Your own static hosting:** serve a `branding/` folder at the site root,
  with a JSON content type for `branding.json`. Make sure a missing file
  returns `404`, or a non-JSON page, so the dashboard falls back cleanly.
- **Cloudflare Pages:** `apps/dashboard/public/_redirects` sends every
  unknown path to `index.html`, so without a file the dashboard gets HTML
  and uses the defaults. To brand a Pages build, add the files under
  `apps/dashboard/public/branding/` before building [unverified: not tested
  on Pages].

## Fixed at build time

These are baked into the dashboard image. Edit the files and rebuild `web`
(`docker compose up -d --build web`, which builds `web` from your checkout):

| What | Where |
| --- | --- |
| Page title and description before JavaScript runs, and what search engines and link previews read: `<title>`, `description`, Open Graph and Twitter tags, `canonical` (points at `https://in.rin.ci/`), `og:image` | `apps/dashboard/index.html` |
| Default favicon and touch icon (`/logo.png`), used until `markUrl` replaces them | `apps/dashboard/public/` |
| The in-app docs (`/#/docs`): five pages rendered from `docs/` | `apps/dashboard/src/docs-page.tsx`, `docs/*.md` |
| The API address (`VITE_API_BASE_URL`; the Compose image uses `same-origin`) | `apps/dashboard/Dockerfile` build argument |
| Whether the landing page shows when `landing.enabled` is not set (`VITE_LANDING`; the Compose image uses `off`) | `apps/dashboard/Dockerfile` build argument |
| Fonts and the ASCII art | the `@rinci/brand` package |

## Fixed in code

These come from the API and are not affected by `branding.json`:

| What | Value | Where |
| --- | --- | --- |
| Product name in sign-up, password-reset and invitation emails, and the OpenAPI title | `APP_NAME` env (default `Rinci Hub`). Restart `api` and `worker` after changing it. | `apps/api/src/libs/auth.ts`, `core/server.ts` |
| Sender display name when the request and user give none (all sign-up, reset and invitation emails) | `Rinci` | `apps/api/src/infra/processor.ts` |
| Name of the system user behind `SERVICE_KEY` | `Rinci Hub Service` | `apps/api/src/modules/auth/service.ts` |
| Sender-domain verification record | TXT `_rinci-hub.<domain>` = `rinci-hub-verify=<token>` | `apps/api/src/modules/tenants/policy.ts` |
| API key prefix | `hub_` | `apps/api/src/libs/auth.ts` |
| Headers on task webhooks | `x-hub-task-kind`, `x-hub-task-name`, `x-hub-task-id`, `x-hub-tenant-id` | `apps/api/src/infra/task-processor.ts` |

Changing any of these means changing the code.
