/**
 * Minimal, code-free templating for workflow definitions.
 *
 *   "{{ input.user.name }}"            → the raw value (object, number, …)
 *   "Hello {{ input.name }}!"          → string interpolation (objects as JSON)
 *   "{{ steps.classify.output.json.score }}"
 *   "{{ steps.fetch.output.body.items[0].id }}"
 *
 * Only property access is supported: there is no expression evaluation, so a
 * definition can never run code on the worker.
 */

const EXPRESSION = /\{\{\s*([^{}]+?)\s*\}\}/g;
const WHOLE_EXPRESSION = /^\{\{\s*([^{}]+?)\s*\}\}$/;
/** A property path: `name`, `user.first_name`, `items[0].title`. Shared with modules/templates. */
export const PATH = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[\d+\])*$/;

export const TEMPLATE_ROOTS = ["input", "steps", "run"] as const;

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

export type TemplateScope = Record<(typeof TEMPLATE_ROOTS)[number], unknown>;

function segments(path: string): Array<string | number> {
  const parts: Array<string | number> = [];
  for (const match of path.matchAll(/([A-Za-z_][A-Za-z0-9_-]*)|\[(\d+)\]/g)) {
    parts.push(match[1] !== undefined ? match[1] : Number(match[2]));
  }
  return parts;
}

export function assertPath(path: string): void {
  if (!PATH.test(path)) throw new TemplateError(`Invalid template expression "{{ ${path} }}"`);
  const root = segments(path)[0];
  if (!(TEMPLATE_ROOTS as readonly string[]).includes(String(root))) {
    throw new TemplateError(
      `Template "{{ ${path} }}" must start with ${TEMPLATE_ROOTS.join(", ")}`,
    );
  }
}

export function lookup(scope: TemplateScope, path: string): unknown {
  assertPath(path);
  return readPath(scope, path);
}

/**
 * Read `path` from `root` through own properties and array indexes only, so
 * `constructor`, `__proto__` and other inherited members are never reached.
 * Callers check the path against PATH first.
 */
export function readPath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const part of segments(path)) {
    if (current === null || current === undefined) return undefined;
    if (typeof part === "number") {
      current = Array.isArray(current) ? current[part] : undefined;
    } else if (typeof current === "object" && Object.prototype.hasOwnProperty.call(current, part)) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Text for a value: empty for null/undefined, JSON for objects and arrays. */
export function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/** Render every string in `value` (deeply). Object keys are not templated. */
export function render(value: unknown, scope: TemplateScope): unknown {
  if (typeof value === "string") {
    const whole = value.match(WHOLE_EXPRESSION);
    if (whole?.[1]) return lookup(scope, whole[1]) ?? null;
    return value.replace(EXPRESSION, (_, path: string) => stringify(lookup(scope, path)));
  }
  if (Array.isArray(value)) return value.map((item) => render(item, scope));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, render(item, scope)]),
    );
  }
  return value;
}

/** Every `{{ path }}` used anywhere in `value`. */
export function templatePaths(value: unknown): string[] {
  const found: string[] = [];
  const visit = (item: unknown) => {
    if (typeof item === "string") {
      for (const match of item.matchAll(EXPRESSION)) if (match[1]) found.push(match[1].trim());
    } else if (Array.isArray(item)) {
      item.forEach(visit);
    } else if (item && typeof item === "object") {
      Object.values(item as Record<string, unknown>).forEach(visit);
    }
  };
  visit(value);
  return found;
}

/** The step id a path reads from, for "steps.<id>…" paths. */
export function referencedStep(path: string): string | undefined {
  const parts = segments(path);
  return parts[0] === "steps" && typeof parts[1] === "string" ? parts[1] : undefined;
}

/** `when` conditions: empty, "false", "0", "null", false, 0, null → false. */
export function isTruthy(value: unknown): boolean {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return !["", "false", "0", "null", "undefined", "no"].includes(normalized);
  }
  return Boolean(value);
}
