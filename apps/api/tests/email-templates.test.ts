import "./support/eden-env";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { app } from "../src/app";
import { useRedisClientForTests } from "../src/libs/redis";
import { AuthRepository } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext, AuthScope, TenantRole, UserRole } from "../src/modules/auth/types";
import { EmailService, type RenderedSendBody } from "../src/modules/email/service";
import { TEMPLATE_LIBRARY } from "../src/modules/templates/library";
import {
  checkTemplate,
  htmlToText,
  renderTemplate,
  sampleValues,
  TemplateRenderError,
  type TemplateContent,
} from "../src/modules/templates/render";
import {
  EmailTemplateFolderRepository,
  EmailTemplateRepository,
  type DbEmailTemplate,
  type DbEmailTemplateFolder,
} from "../src/modules/templates/repository";
import { validateDefinition } from "../src/modules/workflows/definition";
import { createStepExecutors } from "../src/modules/workflows/steps";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-15T23:30:00Z");

// ------------------------------------------------------------------ renderer

function content(overrides: Partial<TemplateContent> = {}): TemplateContent {
  return { subject: "Hi {{ name }}", html: "<p>Hi {{ name }}</p>", text: null, variables: [], ...overrides };
}

const ctx = { tenantName: "Acme & Co", to: "ada@example.com", now: NOW };

describe("template renderer", () => {
  it("escapes {{ }} in HTML, keeps {{{ }}} raw, and does not escape subject or text", () => {
    const result = renderTemplate(
      content({
        subject: "Hi {{ name }}",
        html: "<p>{{ name }}</p><div>{{{ block }}}</div>",
        text: "Hi {{ name }} {{{ block }}}",
      }),
      { name: `<b>"Ada" & 'Bob'</b>`, block: "<b>bold</b>" },
      ctx,
    );
    expect(result.html).toBe("<p>&lt;b&gt;&quot;Ada&quot; &amp; &#39;Bob&#39;&lt;/b&gt;</p><div><b>bold</b></div>");
    expect(result.subject).toBe(`Hi <b>"Ada" & 'Bob'</b>`);
    expect(result.text).toBe(`Hi <b>"Ada" & 'Bob'</b> <b>bold</b>`);
  });

  it("reads nested paths and array indexes, renders objects as JSON and unknown paths as empty", () => {
    const result = renderTemplate(
      content({ subject: "x", html: "", text: "{{ user.first_name }}|{{ items[1].title }}|{{ user }}|{{ nope.deep }}|{{ count }}|{{ ok }}" }),
      { user: { first_name: "Ada" }, items: [{ title: "a" }, { title: "b" }], count: 3, ok: false },
      ctx,
    );
    expect(result.text).toBe('Ada|b|{"first_name":"Ada"}||3|false');
  });

  it("never reaches inherited members or runs code", () => {
    const result = renderTemplate(
      content({
        subject: "x",
        html: "",
        text: "[{{ constructor.constructor }}][{{ __proto__ }}][{{ name.constructor }}][{{ toString }}][{{ a + b }}][{{ process.env }}]",
      }),
      { name: "Ada" },
      ctx,
    );
    expect(result.text).toBe("[][][][][][]");
  });

  it("does not re-scan inserted values", () => {
    const result = renderTemplate(content({ subject: "{{ a }}", html: "{{{ a }}}", text: "{{ a }}" }), { a: "{{ tenant.name }}" }, ctx);
    expect(result.subject).toBe("{{ tenant.name }}");
    expect(result.html).toBe("{{ tenant.name }}");
  });

  it("fills the automatic variables, which callers cannot override", () => {
    const result = renderTemplate(
      content({ subject: "{{ tenant.name }}", html: "{{ email.to }} {{ now.date }}", text: "{{ tenant.name }}" }),
      { tenant: { name: "Spoofed" } },
      ctx,
    );
    expect(result.subject).toBe("Acme & Co");
    expect(result.html).toBe("ada@example.com 2026-12-15");
  });

  it("lists required variables that are missing or empty", () => {
    const result = renderTemplate(
      content({
        variables: [
          { name: "name", required: true },
          { name: "user.id", required: true },
          { name: "blank", required: true },
          { name: "optional", required: false },
          { name: "zero", required: true },
        ],
      }),
      { name: "Ada", blank: "  ", zero: 0 },
      ctx,
    );
    expect(result.missing).toEqual(["user.id", "blank"]);
  });

  it("derives the text from the HTML when the text is empty, and strips line breaks from the subject", () => {
    const result = renderTemplate(
      content({
        subject: "Hello {{ name }}",
        html: '<style>p{}</style><h1>Title</h1><p>Hi {{ name }}<br>next</p><a href="https://x.test/a?b=1&amp;c=2">Open</a>',
        text: "  ",
      }),
      { name: "Ada\r\nBcc: evil@example.com" },
      ctx,
    );
    expect(result.subject).toBe("Hello Ada Bcc: evil@example.com");
    expect(result.text).toBe("Title\nHi Ada Bcc: evil@example.com\nnext\nOpen (https://x.test/a?b=1&c=2)");
    expect(htmlToText("<ul><li>a</li><li>b</li></ul>&nbsp;&lt;x&gt;")).toBe("- a\n- b\n<x>");
  });

  it("caps the rendered size", () => {
    const html = Array.from({ length: 20 }, () => "{{ big }}").join("");
    expect(() => renderTemplate(content({ html }), { big: "x".repeat(30_000) }, ctx)).toThrow(TemplateRenderError);
  });

  it("rejects invalid expressions and variable declarations when saving", () => {
    expect(checkTemplate(content())).toEqual([]);
    const errors = checkTemplate(
      content({
        subject: "{{ a + b }} {{{ raw }}}",
        variables: [
          { name: "ok", required: true },
          { name: "ok", required: false },
          { name: "tenant.name", required: false },
          { name: "bad name", required: false },
        ],
      }),
    );
    expect(errors.join("\n")).toContain('"{{ a + b }}" is not a variable path');
    expect(errors.join("\n")).toContain("only allowed in the HTML");
    expect(errors.join("\n")).toContain('"ok" is declared twice');
    expect(errors.join("\n")).toContain("fills automatically");
    expect(errors.join("\n")).toContain('"bad name" is not a variable path');
  });

  it("builds nested sample values and ignores prototype paths", () => {
    expect(
      sampleValues([
        { name: "user.first_name", required: true, sample: "Ada" },
        { name: "items[0].title", required: false, sample: "Book" },
        { name: "__proto__.polluted", required: false, sample: "yes" },
        { name: "none", required: false },
      ]),
    ).toEqual({ user: { first_name: "Ada" }, items: [{ title: "Book" }] });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("ships library templates that are valid and render with their samples", () => {
    expect(TEMPLATE_LIBRARY.map((template) => template.key)).toEqual([
      "welcome",
      "verify-email",
      "password-reset",
      "sign-in-code",
      "magic-link",
      "invitation",
      "receipt",
      "notification",
      "announcement",
    ]);
    for (const template of TEMPLATE_LIBRARY) {
      expect(checkTemplate(template)).toEqual([]);
      const result = renderTemplate(template, sampleValues(template.variables), ctx);
      expect(result.missing).toEqual([]);
      expect(result.html).toContain("max-width:600px");
      expect(result.html).toContain("Acme &amp; Co");
      expect(result.html).not.toMatch(/<script|<link|<img|\{\{/);
      expect(`${template.html}${template.text}${template.description}`).not.toContain("—");
    }
  });
});

// -------------------------------------------------------------------- routes

let caller: AuthContext;
let table: DbEmailTemplate[] = [];
let folders: DbEmailTemplateFolder[] = [];
let sent: Array<{ data: RenderedSendBody; jobId?: string }> = [];
let events: Array<Parameters<typeof AuthRepository.recordEmailEvent>[0]> = [];

const original = {
  repo: { ...EmailTemplateRepository },
  folderRepo: { ...EmailTemplateFolderRepository },
  authenticate: AuthManager.authenticate,
  recordUsage: AuthRepository.recordUsage,
  recordLog: AuthRepository.recordLog,
  recordEmailEvent: AuthRepository.recordEmailEvent,
  send: EmailService.send,
};

function as(
  role: TenantRole,
  scopes: AuthScope[] = ["user"],
  method: AuthContext["method"] = "session",
  tenantId = TENANT,
  userRole: UserRole = "user",
): AuthContext {
  return {
    user: { id: `user-${role}`, email: `${role}@acme.test`, role: userRole },
    method,
    provider: "better-auth",
    scopes,
    tenant: { id: tenantId, slug: "acme", name: "Acme", role, settings: {} },
  };
}

function seed(input: Partial<DbEmailTemplate> = {}): DbEmailTemplate {
  const row: DbEmailTemplate = {
    id: crypto.randomUUID(),
    tenantId: TENANT,
    folderId: null,
    slug: "welcome",
    name: "Welcome",
    description: null,
    subject: "Welcome {{ name }}",
    html: "<p>Hello {{ name }} from {{ tenant.name }}</p>",
    text: null,
    variables: [{ name: "name", required: true, sample: "Ada" }],
    version: 1,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    updatedBy: null,
    ...input,
  };
  table.push(row);
  return row;
}

function seedFolder(input: Partial<DbEmailTemplateFolder> = {}): DbEmailTemplateFolder {
  const row: DbEmailTemplateFolder = {
    id: crypto.randomUUID(),
    tenantId: TENANT,
    name: "Onboarding",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...input,
  };
  folders.push(row);
  return row;
}

function uniqueViolation() {
  return Object.assign(new Error("duplicate key"), { code: "23505" });
}

function call(method: string, path: string, body?: unknown) {
  return app.handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { authorization: "Bearer test", "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

beforeAll(() => {
  useRedisClientForTests(null);
  AuthManager.authenticate = (async () => caller) as typeof AuthManager.authenticate;
  AuthRepository.recordUsage = (async () => undefined) as typeof AuthRepository.recordUsage;
  AuthRepository.recordLog = (async () => undefined) as typeof AuthRepository.recordLog;
  AuthRepository.recordEmailEvent = (async (input) => {
    events.push(input);
  }) as typeof AuthRepository.recordEmailEvent;
  EmailService.send = (async (data: RenderedSendBody, opts?: { jobId?: string }) => {
    sent.push({ data, jobId: opts?.jobId });
    return { queued: true };
  }) as typeof EmailService.send;

  EmailTemplateRepository.list = async (tenantId) => table.filter((row) => row.tenantId === tenantId);
  EmailTemplateRepository.find = async (tenantId, ref) =>
    table.find((row) => row.tenantId === tenantId && (row.id === ref || row.slug === ref)) ?? null;
  EmailTemplateRepository.slugsLike = async (tenantId, prefix) =>
    table.filter((row) => row.tenantId === tenantId && row.slug.startsWith(prefix)).map((row) => row.slug);
  EmailTemplateRepository.create = async (input) => {
    if (table.some((row) => row.tenantId === input.tenantId && row.slug === input.slug)) throw uniqueViolation();
    return seed({ ...input, version: 1 });
  };
  EmailTemplateRepository.update = async (tenantId, id, patch, updatedBy) => {
    const row = table.find((item) => item.tenantId === tenantId && item.id === id);
    if (!row) return null;
    if (patch.slug && table.some((item) => item !== row && item.tenantId === tenantId && item.slug === patch.slug)) {
      throw uniqueViolation();
    }
    Object.assign(row, patch, { updatedBy, version: row.version + 1, updatedAt: new Date() });
    return row;
  };
  EmailTemplateRepository.move = async (tenantId, id, folderId) => {
    const row = table.find((item) => item.tenantId === tenantId && item.id === id);
    if (!row) return null;
    row.folderId = folderId;
    return row;
  };
  EmailTemplateFolderRepository.list = async (tenantId) =>
    folders
      .filter((row) => row.tenantId === tenantId)
      .map((row) => ({ ...row, templateCount: table.filter((item) => item.folderId === row.id).length }));
  EmailTemplateFolderRepository.find = async (tenantId, id) =>
    folders.find((row) => row.tenantId === tenantId && row.id === id) ?? null;
  EmailTemplateFolderRepository.count = async (tenantId) => folders.filter((row) => row.tenantId === tenantId).length;
  EmailTemplateFolderRepository.create = async (tenantId, name) => {
    if (folders.some((row) => row.tenantId === tenantId && row.name === name)) throw uniqueViolation();
    return seedFolder({ tenantId, name });
  };
  EmailTemplateFolderRepository.rename = async (tenantId, id, name) => {
    const row = folders.find((item) => item.tenantId === tenantId && item.id === id);
    if (!row) return null;
    if (folders.some((item) => item !== row && item.tenantId === tenantId && item.name === name)) throw uniqueViolation();
    row.name = name;
    return row;
  };
  EmailTemplateFolderRepository.remove = async (tenantId, id) => {
    const row = folders.find((item) => item.tenantId === tenantId && item.id === id);
    if (!row) return false;
    folders = folders.filter((item) => item !== row);
    // ON DELETE SET NULL
    for (const template of table) if (template.folderId === id) template.folderId = null;
    return true;
  };
  EmailTemplateRepository.remove = async (tenantId, id) => {
    const before = table.length;
    table = table.filter((row) => !(row.tenantId === tenantId && row.id === id));
    return table.length < before;
  };
});

afterAll(() => {
  useRedisClientForTests(undefined);
  Object.assign(EmailTemplateRepository, original.repo);
  Object.assign(EmailTemplateFolderRepository, original.folderRepo);
  AuthManager.authenticate = original.authenticate;
  AuthRepository.recordUsage = original.recordUsage;
  AuthRepository.recordLog = original.recordLog;
  AuthRepository.recordEmailEvent = original.recordEmailEvent;
  EmailService.send = original.send;
});

beforeEach(() => {
  table = [];
  folders = [];
  sent = [];
  events = [];
  caller = as("admin");
});

const newTemplate = {
  slug: "order-shipped",
  name: "Order shipped",
  subject: "Order {{ order.id }} shipped",
  html: "<p>Hi {{ name }}</p>",
  variables: [
    { name: "name", required: true, sample: "Ada" },
    { name: "order.id", required: true, sample: "42" },
  ],
};

describe("template CRUD", () => {
  it("creates, reads by id and slug, lists only the caller's tenant, and deletes", async () => {
    seed({ tenantId: OTHER_TENANT, slug: "secret" });
    const created = await call("POST", "/templates", newTemplate);
    expect(created.status).toBe(200);
    const template = (await created.json()) as { id: string; version: number; text: string | null; updatedBy: string };
    expect(template.version).toBe(1);
    expect(template.text).toBeNull();
    expect(template.updatedBy).toBe("user-admin");

    expect((await call("GET", `/templates/${template.id}`)).status).toBe(200);
    expect((await call("GET", "/templates/order-shipped")).status).toBe(200);
    expect((await call("GET", "/templates/secret")).status).toBe(404);
    const list = (await (await call("GET", "/templates")).json()) as { templates: Array<{ slug: string }> };
    expect(list.templates.map((item) => item.slug)).toEqual(["order-shipped"]);

    expect((await call("DELETE", `/templates/${template.id}`)).status).toBe(200);
    expect((await call("GET", `/templates/${template.id}`)).status).toBe(404);
  });

  it("does not touch another tenant's template by id", async () => {
    const other = seed({ tenantId: OTHER_TENANT });
    expect((await call("PATCH", `/templates/${other.id}`, { name: "x" })).status).toBe(404);
    expect((await call("DELETE", `/templates/${other.id}`)).status).toBe(404);
    expect((await call("POST", `/templates/${other.id}/render`, { variables: { name: "a" } })).status).toBe(404);
    expect(other.name).toBe("Welcome");
  });

  it("validates slug, syntax and limits", async () => {
    expect((await call("POST", "/templates", { ...newTemplate, slug: "Bad Slug" })).status).toBe(400);
    expect((await call("POST", "/templates", { ...newTemplate, slug: "library" })).status).toBe(400);
    expect((await call("POST", "/templates", { ...newTemplate, slug: "a".repeat(65) })).status).toBe(400);
    expect((await call("POST", "/templates", { ...newTemplate, html: "{{ a.b() }}" })).status).toBe(400);
    expect((await call("POST", "/templates", { ...newTemplate, subject: "x".repeat(301) })).status).toBe(400);
    expect((await call("POST", "/templates", { ...newTemplate, html: "x".repeat(200 * 1024 + 1) })).status).toBe(400);
    expect((await call("POST", "/templates", { ...newTemplate, text: "x".repeat(100 * 1024 + 1) })).status).toBe(400);
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ name: `v${i}`, required: false }));
    expect((await call("POST", "/templates", { ...newTemplate, variables: tooMany })).status).toBe(400);
    expect(table).toHaveLength(0);
  });

  it("keeps slugs unique per tenant", async () => {
    seed({ slug: "order-shipped" });
    seed({ tenantId: OTHER_TENANT, slug: "taken" });
    expect((await call("POST", "/templates", newTemplate)).status).toBe(409);
    expect((await call("POST", "/templates", { ...newTemplate, slug: "taken" })).status).toBe(200);
    const row = seed({ slug: "other" });
    expect((await call("PATCH", `/templates/${row.id}`, { slug: "order-shipped" })).status).toBe(409);
  });

  it("increments the version on every update and checks the merged content", async () => {
    const row = seed();
    const first = (await (await call("PATCH", `/templates/${row.id}`, { name: "Hello" })).json()) as { version: number };
    expect(first.version).toBe(2);
    const second = (await (await call("PATCH", `/templates/${row.id}`, { text: "Hi {{ name }}" })).json()) as {
      version: number;
      text: string;
    };
    expect(second).toMatchObject({ version: 3, text: "Hi {{ name }}" });
    expect((await call("PATCH", `/templates/${row.id}`, { text: "{{ x - 1 }}" })).status).toBe(400);
    expect(row.version).toBe(3);
  });

  it("duplicates under a free slug", async () => {
    const row = seed();
    seed({ slug: "welcome-copy" });
    const copy = (await (await call("POST", `/templates/${row.id}/duplicate`)).json()) as { slug: string; name: string };
    expect(copy).toMatchObject({ slug: "welcome-copy-2", name: "Welcome (copy)" });
  });

  it("lets members and send keys read and render, but only admins write", async () => {
    const row = seed();
    for (const reader of [as("member"), as("member", ["emails:send"], "api_key"), as("member", ["user"], "api_key")]) {
      caller = reader;
      expect((await call("GET", "/templates")).status).toBe(200);
      expect((await call("GET", "/templates/library")).status).toBe(200);
      expect((await call("POST", "/templates/welcome/render", { variables: { name: "Ada" } })).status).toBe(200);
      expect((await call("POST", "/templates", newTemplate)).status).toBe(403);
      expect((await call("PATCH", `/templates/${row.id}`, { name: "x" })).status).toBe(403);
      expect((await call("DELETE", `/templates/${row.id}`)).status).toBe(403);
      expect((await call("POST", "/templates/library/welcome")).status).toBe(403);
    }
    caller = as("owner", ["ai:invoke"], "api_key");
    expect((await call("GET", "/templates")).status).toBe(403);
    // An admin's key needs the user scope to write, like tenant email providers.
    caller = as("admin", ["emails:send"], "api_key");
    expect((await call("POST", "/templates", newTemplate)).status).toBe(403);
    caller = as("admin", ["user"], "api_key");
    expect((await call("POST", "/templates", newTemplate)).status).toBe(200);
    caller = as("member", ["*"], "service_key", TENANT, "service");
    expect((await call("DELETE", `/templates/${row.id}`)).status).toBe(200);
  });
});

describe("template folders", () => {
  it("creates, lists with counts, renames and keeps names unique per tenant", async () => {
    seedFolder({ tenantId: OTHER_TENANT, name: "Theirs" });
    const created = await call("POST", "/template-folders", { name: "  Billing  " });
    expect(created.status).toBe(200);
    const folder = (await created.json()) as { id: string; name: string; templateCount: number };
    expect(folder).toMatchObject({ name: "Billing", templateCount: 0 });
    seed({ folderId: folder.id });
    expect((await call("POST", "/template-folders", { name: "Billing" })).status).toBe(409);
    expect((await call("POST", "/template-folders", { name: "Theirs" })).status).toBe(200);
    expect((await call("POST", "/template-folders", { name: " " })).status).toBe(400);

    const list = (await (await call("GET", "/template-folders")).json()) as {
      folders: Array<{ name: string; templateCount: number }>;
    };
    expect(list.folders.map((item) => [item.name, item.templateCount])).toEqual([
      ["Billing", 1],
      ["Theirs", 0],
    ]);

    const renamed = await call("PATCH", `/template-folders/${folder.id}`, { name: "Payments" });
    expect(await renamed.json()).toMatchObject({ name: "Payments", templateCount: 1 });
    expect((await call("PATCH", `/template-folders/${folder.id}`, { name: "Theirs" })).status).toBe(409);
  });

  it("deletes a folder and keeps its templates, out of any folder", async () => {
    const folder = seedFolder();
    const row = seed({ folderId: folder.id });
    expect((await call("DELETE", `/template-folders/${folder.id}`)).status).toBe(200);
    expect(row.folderId).toBeNull();
    expect(table).toHaveLength(1);
    expect((await call("DELETE", `/template-folders/${folder.id}`)).status).toBe(404);
  });

  it("does not touch another tenant's folder and limits the folder count", async () => {
    const theirs = seedFolder({ tenantId: OTHER_TENANT });
    expect((await call("PATCH", `/template-folders/${theirs.id}`, { name: "x" })).status).toBe(404);
    expect((await call("DELETE", `/template-folders/${theirs.id}`)).status).toBe(404);
    expect((await call("PATCH", "/template-folders/not-a-uuid", { name: "x" })).status).toBe(404);
    expect(theirs.name).toBe("Onboarding");
    for (let i = 0; i < 200; i += 1) seedFolder({ name: `f${i}` });
    expect((await call("POST", "/template-folders", { name: "one more" })).status).toBe(409);
  });

  it("creates and moves templates into folders of the tenant only, without a new version", async () => {
    const folder = seedFolder();
    const theirs = seedFolder({ tenantId: OTHER_TENANT });
    const created = (await (await call("POST", "/templates", { ...newTemplate, folderId: folder.id })).json()) as {
      id: string;
      folderId: string;
    };
    expect(created.folderId).toBe(folder.id);
    expect((await call("POST", "/templates", { ...newTemplate, slug: "x", folderId: theirs.id })).status).toBe(400);
    expect((await call("POST", "/templates", { ...newTemplate, slug: "y", folderId: "nope" })).status).toBe(400);

    const row = seed({ version: 3 });
    const updatedAt = row.updatedAt;
    const moved = (await (await call("PATCH", `/templates/${row.id}`, { folderId: folder.id })).json()) as {
      folderId: string;
      version: number;
    };
    expect(moved).toMatchObject({ folderId: folder.id, version: 3 });
    expect(row.updatedAt).toBe(updatedAt);
    expect((await call("PATCH", `/templates/${row.id}`, { folderId: theirs.id })).status).toBe(400);
    expect(row.folderId).toBe(folder.id);

    const out = (await (await call("PATCH", `/templates/${row.id}`, { folderId: null })).json()) as { folderId: null };
    expect(out.folderId).toBeNull();
    // A move with a content change is a normal update.
    const both = (await (await call("PATCH", `/templates/${row.id}`, { folderId: folder.id, name: "Renamed" })).json()) as {
      folderId: string;
      version: number;
    };
    expect(both).toMatchObject({ folderId: folder.id, version: 4 });

    const copy = (await (await call("POST", `/templates/${row.id}/duplicate`)).json()) as { folderId: string };
    expect(copy.folderId).toBe(folder.id);
  });

  it("lets members read folders, but only admins change them", async () => {
    const folder = seedFolder();
    const row = seed();
    caller = as("member");
    expect((await call("GET", "/template-folders")).status).toBe(200);
    expect((await call("POST", "/template-folders", { name: "x" })).status).toBe(403);
    expect((await call("PATCH", `/template-folders/${folder.id}`, { name: "x" })).status).toBe(403);
    expect((await call("DELETE", `/template-folders/${folder.id}`)).status).toBe(403);
    expect((await call("PATCH", `/templates/${row.id}`, { folderId: folder.id })).status).toBe(403);
    caller = as("owner", ["ai:invoke"], "api_key");
    expect((await call("GET", "/template-folders")).status).toBe(403);
  });
});

describe("render, preview and library routes", () => {
  it("renders a stored template and answers 422 listing missing required variables", async () => {
    seed();
    const ok = await call("POST", "/templates/welcome/render", { variables: { name: "<Ada>" }, to: "ada@example.com" });
    expect(await ok.json()).toEqual({
      subject: "Welcome <Ada>",
      html: "<p>Hello &lt;Ada&gt; from Acme</p>",
      text: "Hello <Ada> from Acme",
      missing: [],
    });
    const missing = await call("POST", "/templates/welcome/render", { variables: {} });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ code: "UNPROCESSABLE", missing: ["name"] });
    const lenient = await call("POST", "/templates/welcome/render", { variables: {}, strict: false });
    expect(lenient.status).toBe(200);
    expect(((await lenient.json()) as { missing: string[] }).missing).toEqual(["name"]);
  });

  it("limits the size of the variables payload", async () => {
    seed();
    const response = await call("POST", "/templates/welcome/render", { variables: { name: "x".repeat(65 * 1024) } });
    expect(response.status).toBe(400);
  });

  it("previews unsaved content with the samples or given values", async () => {
    const body = { subject: "Hi {{ name }}", html: "<b>{{ name }}</b>", variables: [{ name: "name", required: true, sample: "Ada" }] };
    expect(await (await call("POST", "/templates/preview", body)).json()).toEqual({
      subject: "Hi Ada",
      html: "<b>Ada</b>",
      text: "Ada",
      missing: [],
    });
    const missing = (await (await call("POST", "/templates/preview", { ...body, values: {} })).json()) as { missing: string[] };
    expect(missing.missing).toEqual(["name"]);
    expect((await call("POST", "/templates/preview", { ...body, html: "{{ 1 + 1 }}" })).status).toBe(400);
  });

  it("lists the library and copies an entry, adding a suffix when the slug is taken", async () => {
    const library = (await (await call("GET", "/templates/library")).json()) as { templates: Array<{ key: string }> };
    expect(library.templates).toHaveLength(TEMPLATE_LIBRARY.length);
    const first = (await (await call("POST", "/templates/library/welcome")).json()) as { slug: string; version: number };
    const second = (await (await call("POST", "/templates/library/welcome")).json()) as { slug: string };
    expect(first).toMatchObject({ slug: "welcome", version: 1 });
    expect(second.slug).toBe("welcome-2");
    expect((await call("POST", "/templates/library/nope")).status).toBe(404);
  });
});

describe("sending with a template", () => {
  it("renders at request time, queues the rendered content and records the template in the event", async () => {
    const row = seed({ version: 4 });
    const response = await call("POST", "/emails", {
      from: "hello@acme.test",
      to: ["ada@example.com", "bob@example.com"],
      template: { id: "welcome", variables: { name: "Ada" } },
    });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.data).toMatchObject({
      to: "ada@example.com, bob@example.com",
      subject: "Welcome Ada",
      html: "<p>Hello Ada from Acme</p>",
      body: "Hello Ada from Acme",
      from: "hello@acme.test",
    });
    expect(events[0]?.subject).toBe("Welcome Ada");
    expect(events[0]?.metadata).toMatchObject({ template: { id: row.id, slug: "welcome", version: 4 }, hasHtml: true });

    // A later edit does not change what was queued.
    row.subject = "Changed";
    expect(sent[0]?.data.subject).toBe("Welcome Ada");
  });

  it("refuses template together with subject, html or text", async () => {
    seed();
    for (const extra of [{ subject: "x" }, { html: "<p>x</p>" }, { text: "x" }]) {
      const response = await call("POST", "/emails", { to: "ada@example.com", template: { id: "welcome" }, ...extra });
      expect(response.status).toBe(400);
    }
    expect((await call("POST", "/emails", { to: "ada@example.com" })).status).toBe(400);
    const legacy = await call("POST", "/emails/send", { to: "ada@example.com", subject: "x", template: { id: "welcome" } });
    expect(legacy.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("answers 422 with the missing variables and 404 for an unknown template", async () => {
    seed();
    const missing = await call("POST", "/emails", { to: "ada@example.com", template: { id: "welcome", variables: {} } });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ missing: ["name"] });
    const unknown = await call("POST", "/emails", { to: "ada@example.com", template: { id: "nope" } });
    expect(unknown.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("does not use another tenant's template", async () => {
    seed({ tenantId: OTHER_TENANT, slug: "theirs" });
    expect((await call("POST", "/emails", { to: "ada@example.com", template: { id: "theirs", variables: { name: "a" } } })).status).toBe(404);
  });

  it("works on the legacy send route", async () => {
    const row = seed();
    const response = await call("POST", "/emails/send", { to: "ada@example.com", template: { id: row.id, variables: { name: "Ada" } } });
    expect(response.status).toBe(200);
    expect(sent[0]?.data).toMatchObject({ subject: "Welcome Ada", html: "<p>Hello Ada from Acme</p>", body: "Hello Ada from Acme" });
    expect(events[0]?.metadata).toMatchObject({ template: { id: row.id, slug: "welcome", version: 1 }, body: "<p>Hello Ada from Acme</p>" });
    // Without a template the legacy body still needs subject and body.
    expect((await call("POST", "/emails/send", { to: "ada@example.com", subject: "x" })).status).toBe(400);
    expect((await call("POST", "/emails/send", { to: "ada@example.com", subject: "x", body: "y" })).status).toBe(200);
  });
});

describe("workflow email step with a template", () => {
  it("validates template against subject, text and html", () => {
    const step = (extra: Record<string, unknown>) => ({ steps: [{ id: "mail", type: "email", to: "{{ input.to }}", ...extra }] });
    expect(validateDefinition(step({ template: "welcome", variables: { name: "{{ input.name }}" } })).ok).toBe(true);
    expect(validateDefinition(step({ template: "welcome", subject: "x" })).ok).toBe(false);
    expect(validateDefinition(step({ subject: "x" })).ok).toBe(false);
    expect(validateDefinition(step({ subject: "x", text: "y", variables: {} })).ok).toBe(false);
    expect(validateDefinition(step({ template: "welcome", variables: { name: "{{ secrets.x }}" } })).ok).toBe(false);
  });

  const runtime = { run: { id: "run-1", workflowId: "wf-1" }, signal: new AbortController().signal } as never;
  const executors = () =>
    createStepExecutors({ tenant: { id: TENANT, slug: "acme", name: "Acme", settings: {} }, userId: null, requestId: null });

  it("renders the tenant's template with the resolved variables and queues it", async () => {
    seed();
    const step = { id: "mail", type: "email", to: "x", template: "welcome", variables: {} } as never;
    const output = await executors().email(step, { to: "ada@example.com", template: "welcome", variables: { name: "Ada" } }, runtime);
    expect(output).toMatchObject({ queued: true, id: "wf_run-1_mail", template: { slug: "welcome", version: 1 } });
    expect(sent[0]).toMatchObject({
      jobId: "wf_run-1_mail",
      data: { to: "ada@example.com", subject: "Welcome Ada", html: "<p>Hello Ada from Acme</p>", body: "Hello Ada from Acme" },
    });
  });

  it("fails without retrying when a variable or the template is missing", async () => {
    seed();
    seed({ tenantId: OTHER_TENANT, slug: "theirs" });
    const step = { id: "mail", type: "email", to: "x", template: "welcome" } as never;
    const missing = executors().email(step, { to: "ada@example.com", template: "welcome", variables: {} }, runtime);
    await expect(missing).rejects.toMatchObject({ name: "NonRetryableStepError", message: expect.stringContaining("name") });
    const other = executors().email(step, { to: "ada@example.com", template: "theirs" }, runtime);
    await expect(other).rejects.toMatchObject({ name: "NonRetryableStepError" });
    expect(sent).toHaveLength(0);
  });
});
