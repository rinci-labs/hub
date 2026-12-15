import type { EmailTemplate, TemplateVariable } from "../api";

/** The API's slug rule: lowercase letters, digits and dashes, 1 to 64 long. */
export const TEMPLATE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Filled by the API on every render; templates do not declare them. */
export const AUTOMATIC_VARIABLES = ["tenant.name", "email.to", "now.date"] as const;

const AUTOMATIC_ROOTS = new Set(["tenant", "email", "now"]);
const PATH = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[\d+\])*$/;
const EXPRESSION = /\{\{\{\s*([^{}]*?)\s*\}\}\}|\{\{\s*([^{}]*?)\s*\}\}/g;

export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

function segments(path: string): Array<string | number> {
  const parts: Array<string | number> = [];
  for (const match of path.matchAll(/([A-Za-z_][A-Za-z0-9_-]*)|\[(\d+)\]/g)) {
    parts.push(match[1] !== undefined ? match[1] : Number(match[2]));
  }
  return parts;
}

/**
 * Values built from the declared samples, as nested objects: a sample for
 * `user.first_name` becomes `{ user: { first_name: "..." } }`.
 */
export function sampleValues(variables: TemplateVariable[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const variable of variables) {
    if (variable.sample === undefined || !PATH.test(variable.name)) continue;
    const parts = segments(variable.name);
    if (parts.some((part) => part === "__proto__" || part === "constructor" || part === "prototype")) continue;
    let current: Record<string | number, unknown> = values;
    parts.forEach((part, index) => {
      if (index === parts.length - 1) {
        current[part] = variable.sample;
        return;
      }
      const existing = current[part];
      if (!existing || typeof existing !== "object") current[part] = typeof parts[index + 1] === "number" ? [] : {};
      current = current[part] as Record<string | number, unknown>;
    });
  }
  return values;
}

/**
 * Variable paths the content uses that are neither declared nor automatic,
 * in order of first use.
 */
export function undeclaredVariables(sources: string[], declared: TemplateVariable[]): string[] {
  const known = new Set(declared.map((variable) => variable.name.trim()));
  const found: string[] = [];
  for (const source of sources) {
    for (const match of source.matchAll(EXPRESSION)) {
      const path = (match[1] ?? match[2] ?? "").trim();
      if (!PATH.test(path) || known.has(path) || found.includes(path)) continue;
      if (AUTOMATIC_ROOTS.has(String(segments(path)[0]))) continue;
      found.push(path);
    }
  }
  return found;
}

/** A curl call that sends this template with the sample values. */
export function templateCurl(apiBase: string, slug: string, variables: Record<string, unknown>): string {
  const base = `${apiBase.replace(/\/$/, "")}/api`;
  const body = JSON.stringify(
    { from: "you@example.com", to: "someone@example.com", template: { id: slug, variables } },
    null,
    2,
  );
  return [
    `curl -X POST "${base}/emails" \\`,
    `  -H "Authorization: Bearer $HUB_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    // Shell single quotes: close, escape, reopen.
    `  -d '${body.replace(/'/g, "'\\''")}'`,
  ].join("\n");
}

/** Folder filter: every template. */
export const ALL_TEMPLATES = "all";
/** Folder filter: templates in no folder. */
export const UNFILED_TEMPLATES = "unfiled";

/**
 * Templates in `folder` (a folder id, ALL_TEMPLATES or UNFILED_TEMPLATES)
 * whose name, slug or description contains every word of `query`, ignoring
 * case.
 */
export function filterTemplates<T extends Pick<EmailTemplate, "folderId" | "name" | "slug" | "description">>(
  templates: T[],
  folder: string,
  query: string,
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return templates.filter((template) => {
    if (folder === UNFILED_TEMPLATES ? template.folderId : folder !== ALL_TEMPLATES && template.folderId !== folder) {
      return false;
    }
    const haystack = `${template.name} ${template.slug} ${template.description ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
