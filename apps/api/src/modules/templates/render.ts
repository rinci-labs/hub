/**
 * Email template rendering. The syntax is the workflow one (property access
 * only, see modules/workflows/template.ts), with HTML escaping:
 *
 *   {{ name }}               escaped in HTML, as-is in subject and text
 *   {{{ items_html }}}       inserted without escaping (trusted values only)
 *   {{ user.first_name }}    nested properties
 *   {{ items[0].title }}     array indexes
 *
 * Objects and arrays render as JSON; unknown paths render as "". Nothing is
 * evaluated, and only own properties are read, so `{{ constructor }}` and
 * `{{ __proto__ }}` render as "".
 */
import type { EmailTemplateVariable } from "../../db/schema";
import { PATH, readPath, stringify } from "../workflows/template";

/** `{{{ raw }}}` or `{{ escaped }}`, matched in one pass so inserted values are never re-scanned. */
const EXPRESSION = /\{\{\{\s*([^{}]*?)\s*\}\}\}|\{\{\s*([^{}]*?)\s*\}\}/g;

/** Roots filled by the hub on every render. Declared variables may not use them. */
export const AUTOMATIC_ROOTS = ["tenant", "email", "now"] as const;

/** Automatic variables, documented in docs/email-templates.md. */
export const AUTOMATIC_VARIABLES = ["tenant.name", "email.to", "now.date"] as const;

export const TEMPLATE_LIMITS = {
  subjectChars: 300,
  htmlBytes: 200 * 1024,
  textBytes: 100 * 1024,
  variables: 50,
  /** JSON size of the values sent with a render or send. */
  valuesBytes: 64 * 1024,
  /** Rendered output, matching the send routes' own limits. */
  renderedSubjectChars: 998,
  renderedBodyChars: 500_000,
} as const;

export class TemplateRenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateRenderError";
  }
}

export interface TemplateContent {
  subject: string;
  html: string;
  /** Null or empty: derived from the rendered HTML. */
  text: string | null;
  variables: EmailTemplateVariable[];
}

export interface RenderContext {
  tenantName: string;
  /** Recipient(s), for `{{ email.to }}`. */
  to?: string | null;
  now?: Date;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  /** Required variables that were missing or empty. */
  missing: string[];
}

export function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Every expression in `source`, with whether it was a raw `{{{ }}}` one. */
export function expressions(source: string): Array<{ path: string; raw: boolean }> {
  const found: Array<{ path: string; raw: boolean }> = [];
  for (const match of source.matchAll(EXPRESSION)) {
    found.push(match[1] !== undefined ? { path: match[1].trim(), raw: true } : { path: (match[2] ?? "").trim(), raw: false });
  }
  return found;
}

function isMissing(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === "string" && value.trim() === "";
}

/**
 * Problems that stop a template from being saved: bad expressions, raw
 * expressions outside the HTML, and declared variables that are invalid,
 * repeated or reuse an automatic root.
 */
export function checkTemplate(content: TemplateContent): string[] {
  const errors: string[] = [];
  const parts: Array<[string, string]> = [
    ["subject", content.subject],
    ["html", content.html],
    ["text", content.text ?? ""],
  ];
  for (const [field, source] of parts) {
    for (const { path, raw } of expressions(source)) {
      const shown = raw ? `{{{ ${path} }}}` : `{{ ${path} }}`;
      if (!PATH.test(path)) errors.push(`${field}: "${shown}" is not a variable path`);
      else if (raw && field !== "html") errors.push(`${field}: "${shown}" is only allowed in the HTML`);
    }
  }
  const seen = new Set<string>();
  for (const variable of content.variables) {
    if (!PATH.test(variable.name)) {
      errors.push(`variables: "${variable.name}" is not a variable path`);
      continue;
    }
    if (seen.has(variable.name)) errors.push(`variables: "${variable.name}" is declared twice`);
    seen.add(variable.name);
    const root = variable.name.split(/[.[]/)[0] ?? "";
    if ((AUTOMATIC_ROOTS as readonly string[]).includes(root)) {
      errors.push(`variables: "${variable.name}" uses "${root}", which the hub fills automatically`);
    }
  }
  return errors;
}

/** The values a render sees: the caller's, then the automatic ones on top. */
export function renderScope(values: Record<string, unknown>, context: RenderContext): Record<string, unknown> {
  const now = context.now ?? new Date();
  return {
    ...values,
    tenant: { name: context.tenantName },
    email: { to: context.to ?? "" },
    now: { date: now.toISOString().slice(0, 10) },
  };
}

function interpolate(
  source: string,
  scope: Record<string, unknown>,
  mode: "html" | "plain",
  limit: number,
  field: string,
): string {
  let length = 0;
  const output = source.replace(EXPRESSION, (_match, rawPath: string | undefined, path: string | undefined) => {
    const expression = (rawPath ?? path ?? "").trim();
    // Invalid paths cannot be saved; render them as nothing just in case.
    const value = PATH.test(expression) ? stringify(readPath(scope, expression)) : "";
    const inserted = mode === "html" && rawPath === undefined ? escapeHtml(value) : value;
    length += inserted.length;
    if (length > limit) throw new TemplateRenderError(`Rendered ${field} is longer than ${limit} characters`);
    return inserted;
  });
  if (output.length > limit) throw new TemplateRenderError(`Rendered ${field} is longer than ${limit} characters`);
  return output;
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };

/**
 * A readable plain-text version of an HTML email: block elements become
 * line breaks, links keep their address, scripts and styles are dropped.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    // Source line breaks are only spaces in HTML; tags below add the real ones.
    .replace(/\s+/g, " ")
    .replace(/<a\b[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_match, _quote, href: string, label: string) => {
      const text = label.replace(/<[^>]+>/g, "").trim();
      if (!text || text === href) return href;
      return /^(https?:|mailto:)/i.test(href) ? `${text} (${href})` : text;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/gi, (_match, name: string) => ENTITIES[name.toLowerCase()] ?? "")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Render subject, HTML and text. Required variables that are missing or
 * empty are listed in `missing`; the caller decides whether that fails.
 */
export function renderTemplate(
  content: TemplateContent,
  values: Record<string, unknown>,
  context: RenderContext,
): RenderedEmail {
  const scope = renderScope(values, context);
  const missing = content.variables
    .filter((variable) => variable.required && isMissing(readPath(scope, variable.name)))
    .map((variable) => variable.name);

  // A header cannot hold line breaks; values must not add any.
  const subject = interpolate(content.subject, scope, "plain", TEMPLATE_LIMITS.renderedSubjectChars, "subject")
    .replace(/[\r\n]+/g, " ")
    .trim();
  const html = interpolate(content.html, scope, "html", TEMPLATE_LIMITS.renderedBodyChars, "html");
  const text = content.text?.trim()
    ? interpolate(content.text, scope, "plain", TEMPLATE_LIMITS.renderedBodyChars, "text")
    : htmlToText(html);
  return { subject, html, text, missing };
}

/** Sample values from the declared variables, for previews and test sends. */
export function sampleValues(variables: EmailTemplateVariable[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const variable of variables) {
    if (variable.sample === undefined || !PATH.test(variable.name)) continue;
    setPath(values, variable.name, variable.sample);
  }
  return values;
}

/** Set a dotted / indexed path on plain objects and arrays, creating them as needed. */
function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts: Array<string | number> = [];
  for (const match of path.matchAll(/([A-Za-z_][A-Za-z0-9_-]*)|\[(\d+)\]/g)) {
    parts.push(match[1] !== undefined ? match[1] : Number(match[2]));
  }
  if (parts.some((part) => part === "__proto__" || part === "constructor" || part === "prototype")) return;
  let current: Record<string | number, unknown> = target;
  parts.forEach((part, index) => {
    if (index === parts.length - 1) {
      current[part] = value;
      return;
    }
    const nextIsIndex = typeof parts[index + 1] === "number";
    const existing = current[part];
    if (!existing || typeof existing !== "object") current[part] = nextIsIndex ? [] : {};
    current = current[part] as Record<string | number, unknown>;
  });
}
