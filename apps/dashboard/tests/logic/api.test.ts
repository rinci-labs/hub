import { afterEach, describe, expect, it } from "bun:test";

import {
  api,
  ApiClient,
  defaultApiBase,
  sessionCacheId,
  toSession,
  type AuthResponse,
  type AuthSession,
} from "@/api";
import { defaultApiBase as configApiBase } from "@/config";
import { json, pathOf, stubFetch, type Captured, type FetchStub } from "./fetch-stub";

const BASE = "https://hub.example.test";

let stub: FetchStub | undefined;
afterEach(() => {
  stub?.restore();
  stub = undefined;
});

/** Stub fetch with one answer for every call; returns the recorded calls. */
function answer(response: () => Response | Promise<Response> = () => json({ ok: true })): Captured[] {
  stub = stubFetch(() => response());
  return stub.calls;
}

function client(token = "tok_1", tenant = "acme") {
  return new ApiClient(BASE, token, tenant);
}

const authResponse: AuthResponse = {
  user: { id: "u1", email: "a@example.com", name: "A", role: "admin" },
  auth: { method: "api_key", provider: "internal", providerId: null, scopes: ["emails:send"] },
  tenant: { id: "t1", slug: "acme", name: "Acme", role: "owner" },
  platformAdmin: true,
};

describe("toSession and sessionCacheId", () => {
  it("builds the kept session from /auth/me", () => {
    expect(toSession("tok", authResponse)).toEqual({
      token: "tok",
      user: authResponse.user,
      scopes: ["emails:send"],
      method: "api_key",
      tenant: authResponse.tenant,
      platformAdmin: true,
    });
  });

  it("identifies the cache by token, or by user for a cookie session", () => {
    const session: AuthSession = toSession("tok", authResponse);
    expect(sessionCacheId(session)).toBe("tok");
    expect(sessionCacheId({ ...session, token: "" })).toBe("session:u1");
  });
});

describe("ApiClient construction", () => {
  it("re-exports the configured API base", () => {
    expect(defaultApiBase).toBe(configApiBase);
  });

  it("prefixes /api, sends bearer and tenant headers, and includes credentials", async () => {
    const calls = answer(() => json(authResponse));
    await client().me();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/api/auth/me`);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer tok_1");
    expect(calls[0]!.headers.get("x-tenant-id")).toBe("acme");
    expect(calls[0]!.credentials).toBe("include");
  });

  it("drops a trailing slash from the base", async () => {
    const calls = answer();
    await new ApiClient(`${BASE}/`).me();
    expect(calls[0]!.url).toBe(`${BASE}/api/auth/me`);
  });

  it("sends neither header without a token or tenant (cookie session)", async () => {
    const calls = answer();
    await new ApiClient(BASE).me();
    expect(calls[0]!.headers.has("authorization")).toBe(false);
    expect(calls[0]!.headers.has("x-tenant-id")).toBe(false);
  });

  it("the shared `api` client uses the default base and no credentials header", async () => {
    const calls = answer();
    await api.me();
    expect(calls[0]!.url).toBe(`${defaultApiBase.replace(/\/$/, "")}/api/auth/me`);
    expect(calls[0]!.headers.has("authorization")).toBe(false);
  });

  it("withToken targets the default base with the token and tenant", async () => {
    const calls = answer();
    await new ApiClient(BASE).withToken("tok_2", "globex").me();
    expect(calls[0]!.url.startsWith(defaultApiBase.replace(/\/$/, ""))).toBe(true);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer tok_2");
    expect(calls[0]!.headers.get("x-tenant-id")).toBe("globex");
  });

  it("withToken(null) and withToken('') rely on the cookie; a null tenant sends no tenant", async () => {
    const calls = answer();
    await api.withToken(null).me();
    await api.withToken("", null).me();
    await api.withToken(undefined, "acme").me();
    expect(calls.map((call) => call.headers.has("authorization"))).toEqual([false, false, false]);
    expect(calls.map((call) => call.headers.get("x-tenant-id"))).toEqual([null, null, "acme"]);
  });

  it("login(token) calls /auth/me with that token and no tenant", async () => {
    const calls = answer(() => json(authResponse));
    const result = await client("old", "acme").login("new_tok");
    expect(result).toEqual(authResponse);
    expect(calls[0]!.url).toBe(`${defaultApiBase.replace(/\/$/, "")}/api/auth/me`);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer new_tok");
    expect(calls[0]!.headers.has("x-tenant-id")).toBe(false);
  });
});

type Case = {
  name: string;
  call: (c: ApiClient) => Promise<unknown>;
  method: string;
  /** Path under /api, with the query string. */
  path: string;
  body?: unknown;
};

const cases: Case[] = [
  { name: "me", call: (c) => c.me(), method: "GET", path: "auth/me" },
  { name: "dashboard()", call: (c) => c.dashboard(), method: "GET", path: "dashboard?scope=mine&limit=50" },
  { name: "dashboard(all)", call: (c) => c.dashboard("all"), method: "GET", path: "dashboard?scope=all&limit=50" },
  { name: "analytics()", call: (c) => c.analytics(), method: "GET", path: "dashboard/analytics?scope=mine&limit=50" },
  { name: "analytics(all)", call: (c) => c.analytics("all"), method: "GET", path: "dashboard/analytics?scope=all&limit=50" },
  { name: "providers", call: (c) => c.providers(), method: "GET", path: "emails/providers" },
  {
    name: "updateProviders",
    call: (c) => c.updateProviders({ order: ["resend", "smtp"], enabled: { zoho: false } }),
    method: "PUT",
    path: "emails/providers",
    body: { order: ["resend", "smtp"], enabled: { zoho: false } },
  },
  {
    name: "registerUser",
    call: (c) => c.registerUser({ email: "b@example.com", name: "B", scopes: ["emails:send"] }),
    method: "POST",
    path: "auth/register",
    body: { email: "b@example.com", name: "B", scopes: ["emails:send"] },
  },
  { name: "users", call: (c) => c.users(), method: "GET", path: "dashboard/users?limit=100" },
  { name: "apiKeys", call: (c) => c.apiKeys(), method: "GET", path: "dashboard/api-keys?limit=200" },
  { name: "revokeApiKey", call: (c) => c.revokeApiKey("key_1"), method: "DELETE", path: "auth/api-keys/key_1" },
  { name: "renewApiKey", call: (c) => c.renewApiKey("key_1"), method: "POST", path: "auth/api-keys/key_1/renew" },
  { name: "usage()", call: (c) => c.usage(), method: "GET", path: "dashboard/usage?scope=mine&limit=50" },
  { name: "usage(all, 10)", call: (c) => c.usage("all", 10), method: "GET", path: "dashboard/usage?scope=all&limit=10" },
  { name: "emailEvents()", call: (c) => c.emailEvents(), method: "GET", path: "dashboard/email-events?scope=mine&limit=50" },
  {
    name: "emailEvents(all, 5)",
    call: (c) => c.emailEvents("all", 5),
    method: "GET",
    path: "dashboard/email-events?scope=all&limit=5",
  },
  { name: "logs()", call: (c) => c.logs(), method: "GET", path: "dashboard/logs?scope=mine&limit=50" },
  { name: "logs(all, 200)", call: (c) => c.logs("all", 200), method: "GET", path: "dashboard/logs?scope=all&limit=200" },
  {
    name: "sendEmail",
    call: (c) => c.sendEmail({ to: ["x@example.com"], subject: "Hi", text: "Hello", tags: [{ name: "k", value: "v" }] }),
    method: "POST",
    path: "emails",
    body: { to: ["x@example.com"], subject: "Hi", text: "Hello", tags: [{ name: "k", value: "v" }] },
  },
  { name: "tenants()", call: (c) => c.tenants(), method: "GET", path: "tenants" },
  { name: "tenants(true)", call: (c) => c.tenants(true), method: "GET", path: "tenants?all=true" },
  {
    name: "createTenant",
    call: (c) => c.createTenant({ name: "Globex", slug: "globex" }),
    method: "POST",
    path: "tenants",
    body: { name: "Globex", slug: "globex" },
  },
  { name: "currentTenant", call: (c) => c.currentTenant(), method: "GET", path: "tenants/current" },
  {
    name: "updateTenant",
    call: (c) => c.updateTenant({ name: "Acme 2", settings: { requestsPerMinute: 60, allowAdhocSmtp: false } }),
    method: "PATCH",
    path: "tenants/current",
    body: { name: "Acme 2", settings: { requestsPerMinute: 60, allowAdhocSmtp: false } },
  },
  { name: "tenantMembers", call: (c) => c.tenantMembers(), method: "GET", path: "tenants/current/members" },
  {
    name: "addTenantMember",
    call: (c) => c.addTenantMember({ email: "m@example.com", role: "member" }),
    method: "POST",
    path: "tenants/current/members",
    body: { email: "m@example.com", role: "member" },
  },
  {
    name: "updateTenantMember",
    call: (c) => c.updateTenantMember("u2", "admin"),
    method: "PATCH",
    path: "tenants/current/members/u2",
    body: { role: "admin" },
  },
  { name: "removeTenantMember", call: (c) => c.removeTenantMember("u2"), method: "DELETE", path: "tenants/current/members/u2" },
  { name: "tenantInvitations", call: (c) => c.tenantInvitations(), method: "GET", path: "tenants/current/invitations" },
  {
    name: "inviteTenantMember",
    call: (c) => c.inviteTenantMember({ email: "i@example.com", role: "admin" }),
    method: "POST",
    path: "tenants/current/invitations",
    body: { email: "i@example.com", role: "admin" },
  },
  {
    name: "cancelTenantInvitation",
    call: (c) => c.cancelTenantInvitation("inv_1"),
    method: "DELETE",
    path: "tenants/current/invitations/inv_1",
  },
  { name: "tenantDomains", call: (c) => c.tenantDomains(), method: "GET", path: "tenants/current/domains" },
  {
    name: "addTenantDomain",
    call: (c) => c.addTenantDomain("mail.acme.test"),
    method: "POST",
    path: "tenants/current/domains",
    body: { domain: "mail.acme.test" },
  },
  {
    name: "verifyTenantDomain",
    call: (c) => c.verifyTenantDomain("dom_1"),
    method: "POST",
    path: "tenants/current/domains/dom_1/verify",
  },
  { name: "removeTenantDomain", call: (c) => c.removeTenantDomain("dom_1"), method: "DELETE", path: "tenants/current/domains/dom_1" },
  { name: "tenantProviders", call: (c) => c.tenantProviders(), method: "GET", path: "tenants/current/email-providers" },
  {
    name: "createTenantProvider",
    call: (c) =>
      c.createTenantProvider({ name: "SMTP", type: "smtp", priority: 1, enabled: true, config: { host: "smtp.test", port: 587 }, secret: "s3cret" }),
    method: "POST",
    path: "tenants/current/email-providers",
    body: { name: "SMTP", type: "smtp", priority: 1, enabled: true, config: { host: "smtp.test", port: 587 }, secret: "s3cret" },
  },
  {
    name: "updateTenantProvider",
    call: (c) => c.updateTenantProvider("prov_1", { enabled: false }),
    method: "PATCH",
    path: "tenants/current/email-providers/prov_1",
    body: { enabled: false },
  },
  {
    name: "testTenantProvider",
    call: (c) => c.testTenantProvider("prov_1", { to: "a@example.com", subject: "Hi" }),
    method: "POST",
    path: "tenants/current/email-providers/prov_1/test",
    body: { to: "a@example.com", subject: "Hi" },
  },
  {
    name: "removeTenantProvider",
    call: (c) => c.removeTenantProvider("prov_1"),
    method: "DELETE",
    path: "tenants/current/email-providers/prov_1",
  },
  { name: "aiModels", call: (c) => c.aiModels(), method: "GET", path: "ai/models" },
  { name: "aiProviders", call: (c) => c.aiProviders(), method: "GET", path: "ai/providers" },
  {
    name: "createAiProvider",
    call: (c) => c.createAiProvider({ name: "Claude", type: "anthropic", config: { models: ["m1"] }, secret: "k" }),
    method: "POST",
    path: "ai/providers",
    body: { name: "Claude", type: "anthropic", config: { models: ["m1"] }, secret: "k" },
  },
  {
    name: "updateAiProvider",
    call: (c) => c.updateAiProvider("ai_1", { priority: 2 }),
    method: "PATCH",
    path: "ai/providers/ai_1",
    body: { priority: 2 },
  },
  { name: "removeAiProvider", call: (c) => c.removeAiProvider("ai_1"), method: "DELETE", path: "ai/providers/ai_1" },
  {
    name: "aiChat",
    call: (c) => c.aiChat({ model: "m1", prompt: "Hi", maxTokens: 10, json: false }),
    method: "POST",
    path: "ai/chat",
    body: { model: "m1", prompt: "Hi", maxTokens: 10, json: false },
  },
  { name: "usageReport()", call: (c) => c.usageReport(), method: "GET", path: "usage?days=30" },
  { name: "usageReport(7)", call: (c) => c.usageReport(7), method: "GET", path: "usage?days=7" },
  { name: "serviceCatalog", call: (c) => c.serviceCatalog(), method: "GET", path: "services/catalog" },
  { name: "serviceAccounts", call: (c) => c.serviceAccounts(), method: "GET", path: "services/accounts" },
  {
    name: "createServiceAccount",
    call: (c) =>
      c.createServiceAccount({
        service: "firecrawl",
        name: "Main",
        priority: 0,
        enabled: true,
        config: { baseUrl: "https://api.firecrawl.dev", authType: "bearer" },
        secret: "fc-key",
      }),
    method: "POST",
    path: "services/accounts",
    body: {
      service: "firecrawl",
      name: "Main",
      priority: 0,
      enabled: true,
      config: { baseUrl: "https://api.firecrawl.dev", authType: "bearer" },
      secret: "fc-key",
    },
  },
  {
    name: "updateServiceAccount",
    call: (c) => c.updateServiceAccount("acc_1", { enabled: false, config: { authType: "header", authName: "x-api-key" } }),
    method: "PATCH",
    path: "services/accounts/acc_1",
    body: { enabled: false, config: { authType: "header", authName: "x-api-key" } },
  },
  {
    name: "removeServiceAccount",
    call: (c) => c.removeServiceAccount("acc_1"),
    method: "DELETE",
    path: "services/accounts/acc_1",
  },
  { name: "workflows", call: (c) => c.workflows(), method: "GET", path: "workflows" },
  {
    name: "validateWorkflow",
    call: (c) => c.validateWorkflow({ steps: [] }),
    method: "POST",
    path: "workflows/validate",
    body: { definition: { steps: [] } },
  },
  {
    name: "createWorkflow",
    call: (c) => c.createWorkflow({ name: "W", definition: { steps: [] }, enabled: true, schedule: { cron: "0 * * * *" } }),
    method: "POST",
    path: "workflows",
    body: { name: "W", definition: { steps: [] }, enabled: true, schedule: { cron: "0 * * * *" } },
  },
  {
    name: "updateWorkflow",
    call: (c) => c.updateWorkflow("wf_1", { enabled: false, schedule: null }),
    method: "PATCH",
    path: "workflows/wf_1",
    body: { enabled: false, schedule: null },
  },
  { name: "removeWorkflow", call: (c) => c.removeWorkflow("wf_1"), method: "DELETE", path: "workflows/wf_1" },
  { name: "emailTemplates", call: (c) => c.emailTemplates(), method: "GET", path: "templates" },
  { name: "emailTemplate", call: (c) => c.emailTemplate("welcome"), method: "GET", path: "templates/welcome" },
  {
    name: "createEmailTemplate",
    call: (c) => c.createEmailTemplate({ slug: "a", name: "A", subject: "S", html: "<p>h</p>", variables: [] }),
    method: "POST",
    path: "templates",
    body: { slug: "a", name: "A", subject: "S", html: "<p>h</p>", variables: [] },
  },
  {
    name: "updateEmailTemplate",
    call: (c) => c.updateEmailTemplate("tpl_1", { name: "B" }),
    method: "PATCH",
    path: "templates/tpl_1",
    body: { name: "B" },
  },
  { name: "removeEmailTemplate", call: (c) => c.removeEmailTemplate("tpl_1"), method: "DELETE", path: "templates/tpl_1" },
  { name: "duplicateEmailTemplate", call: (c) => c.duplicateEmailTemplate("tpl_1"), method: "POST", path: "templates/tpl_1/duplicate" },
  {
    name: "renderEmailTemplate",
    call: (c) => c.renderEmailTemplate("welcome", { variables: { name: "Ada" }, strict: false }),
    method: "POST",
    path: "templates/welcome/render",
    body: { variables: { name: "Ada" }, strict: false },
  },
  {
    name: "previewEmailTemplate",
    call: (c) => c.previewEmailTemplate({ subject: "S", html: "<p>h</p>", variables: [] }),
    method: "POST",
    path: "templates/preview",
    body: { subject: "S", html: "<p>h</p>", variables: [] },
  },
  { name: "templateLibrary", call: (c) => c.templateLibrary(), method: "GET", path: "templates/library" },
  { name: "brandingSettings", call: (c) => c.brandingSettings(), method: "GET", path: "settings/branding" },
  {
    name: "updateBrandingSettings",
    call: (c) => c.updateBrandingSettings({ name: "Mulfu" }),
    method: "PUT",
    path: "settings/branding",
    body: { name: "Mulfu" },
  },
  { name: "aiStats", call: (c) => c.aiStats(30), method: "GET", path: "usage/ai?days=30" },
  { name: "copyLibraryTemplate", call: (c) => c.copyLibraryTemplate("receipt"), method: "POST", path: "templates/library/receipt" },
  { name: "moveEmailTemplate", call: (c) => c.moveEmailTemplate("tpl_1", null), method: "PATCH", path: "templates/tpl_1", body: { folderId: null } },
  { name: "templateFolders", call: (c) => c.templateFolders(), method: "GET", path: "template-folders" },
  { name: "createTemplateFolder", call: (c) => c.createTemplateFolder("Billing"), method: "POST", path: "template-folders", body: { name: "Billing" } },
  { name: "renameTemplateFolder", call: (c) => c.renameTemplateFolder("fld_1", "Billing"), method: "PATCH", path: "template-folders/fld_1", body: { name: "Billing" } },
  { name: "removeTemplateFolder", call: (c) => c.removeTemplateFolder("fld_1"), method: "DELETE", path: "template-folders/fld_1" },
  {
    name: "runWorkflow()",
    call: (c) => c.runWorkflow("wf_1", { a: 1 }),
    method: "POST",
    path: "workflows/wf_1/runs",
    body: { input: { a: 1 }, waitMs: 0 },
  },
  {
    name: "runWorkflow(wait)",
    call: (c) => c.runWorkflow("wf_1", {}, 5_000),
    method: "POST",
    path: "workflows/wf_1/runs",
    body: { input: {}, waitMs: 5_000 },
  },
  { name: "workflowRuns()", call: (c) => c.workflowRuns(), method: "GET", path: "workflows/runs?limit=50" },
  { name: "workflowRuns(id, 10)", call: (c) => c.workflowRuns("wf_1", 10), method: "GET", path: "workflows/wf_1/runs?limit=10" },
  { name: "workflowRun", call: (c) => c.workflowRun("run_1"), method: "GET", path: "workflows/runs/run_1" },
  { name: "cancelWorkflowRun", call: (c) => c.cancelWorkflowRun("run_1"), method: "POST", path: "workflows/runs/run_1/cancel" },
  {
    name: "resendEmailEvent",
    call: (c) => c.resendEmailEvent("ev_1"),
    method: "POST",
    path: "dashboard/email-events/ev_1/resend",
  },
  { name: "authSettings", call: (c) => c.authSettings(), method: "GET", path: "settings/auth" },
  {
    name: "updateAuthSettings",
    call: (c) => c.updateAuthSettings({ signUp: false, allowedEmailDomains: ["acme.dev"] }),
    method: "PUT",
    path: "settings/auth",
    body: { signUp: false, allowedEmailDomains: ["acme.dev"] },
  },
  { name: "authConfig", call: (c) => c.authConfig(), method: "GET", path: "auth/config" },
];

describe("ApiClient methods", () => {
  it("covers every public JSON method of ApiClient", () => {
    const methods = Object.getOwnPropertyNames(ApiClient.prototype).filter(
      (name) => !["constructor", "json", "withToken", "login", "callService"].includes(name),
    );
    const covered = new Set(cases.map((item) => item.name.replace(/\(.*$/, "")));
    expect(methods.filter((name) => !covered.has(name))).toEqual([]);
  });

  it.each(cases.map((item) => [item.name, item] as const))("%s", async (_name, item) => {
    const reply = { id: "x", nested: { ok: true } };
    const calls = answer(() => json(reply));
    const result = await item.call(client());

    expect(result).toEqual(reply);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.method).toBe(item.method);
    expect(pathOf(call!)).toBe(`/api/${item.path}`);
    expect(call!.url.startsWith(`${BASE}/api/`)).toBe(true);
    expect(call!.headers.get("authorization")).toBe("Bearer tok_1");
    expect(call!.headers.get("x-tenant-id")).toBe("acme");
    if (item.body === undefined) {
      expect(call!.body).toBeNull();
    } else {
      expect(call!.headers.get("content-type")).toContain("application/json");
      expect(JSON.parse(call!.body ?? "null")).toEqual(item.body);
    }
  });

  it("puts the scope and limit into the query, not the body", async () => {
    const calls = answer();
    await client().usage("all", 25);
    const url = new URL(calls[0]!.url);
    expect(Object.fromEntries(url.searchParams)).toEqual({ scope: "all", limit: "25" });
  });
});

describe("ApiClient errors", () => {
  it("uses error.message from the JSON body and the request id from the body", async () => {
    answer(() => json({ error: { message: "Domain already exists" }, requestId: "req_body" }, { status: 409 }));
    await expect(client().addTenantDomain("a.test")).rejects.toThrow("Domain already exists (request req_body)");
  });

  it("falls back to a top-level message", async () => {
    answer(() => json({ message: "Not allowed" }, { status: 403 }));
    await expect(client().users()).rejects.toThrow(new Error("Not allowed"));
  });

  it("prefers error.message over message", async () => {
    answer(() => json({ error: { message: "Specific" }, message: "Generic" }, { status: 400 }));
    await expect(client().me()).rejects.toThrow(new Error("Specific"));
  });

  it("takes the request id from x-request-id when the body has none", async () => {
    answer(() => json({ message: "Nope" }, { status: 401, headers: { "x-request-id": "req_hdr" } }));
    await expect(client().me()).rejects.toThrow(new Error("Nope (request req_hdr)"));
  });

  it("says which status failed when the body is not JSON", async () => {
    answer(() => new Response("<html>bad gateway</html>", { status: 404, headers: { "content-type": "text/html" } }));
    await expect(client().me()).rejects.toThrow(new Error("Request failed with status 404"));
  });

  it("says which status failed for an empty body, with the header request id", async () => {
    answer(() => new Response(null, { status: 403, headers: { "x-request-id": "req_9" } }));
    await expect(client().me()).rejects.toThrow(new Error("Request failed with status 403 (request req_9)"));
  });

  it("falls back to the status for a JSON body without a message", async () => {
    answer(() => json({ error: {} }, { status: 422 }));
    await expect(client().createTenant({ name: "x" })).rejects.toThrow(new Error("Request failed with status 422"));
  });

  it("does not retry a failed POST", async () => {
    const calls = answer(() => json({ error: { message: "Boom" } }, { status: 500 }));
    await expect(client().sendEmail({ to: "a@example.com", subject: "s" })).rejects.toThrow(new Error("Boom"));
    expect(calls).toHaveLength(1);
  });

  it("passes network errors through", async () => {
    answer(() => Promise.reject(new TypeError("Failed to fetch")));
    await expect(client().createTenant({ name: "x" })).rejects.toThrow();
  });

  it("rejects when a 2xx answer is not JSON", async () => {
    answer(() => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } }));
    await expect(client().me()).rejects.toThrow();
  });
});

describe("ApiClient.callService", () => {
  function upstream(body = '{"ok":true}', init: ResponseInit = {}) {
    return () => new Response(body, { status: 200, statusText: "OK", ...init });
  }

  it("sends GET /api/services/<service>/<path> with the tenant and auth headers and no body", async () => {
    const calls = answer(upstream());
    await client().callService({ service: "firecrawl", path: "v1/scrape", method: "GET", body: '{"ignored":true}' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(`${BASE}/api/services/firecrawl/v1/scrape`);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer tok_1");
    expect(calls[0]!.headers.get("x-tenant-id")).toBe("acme");
    expect(calls[0]!.body).toBeNull();
    expect(calls[0]!.headers.has("content-type")).toBe(false);
  });

  it("sends no body for HEAD", async () => {
    const calls = answer(() => new Response(null, { status: 200 }));
    await client().callService({ service: "s", path: "x", method: "head", body: "{}" });
    expect(calls[0]!.method).toBe("HEAD");
    expect(calls[0]!.body).toBeNull();
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("sends the raw body as JSON for %s", async (method) => {
    const calls = answer(upstream());
    await client().callService({ service: "firecrawl", path: "v1/scrape", method, body: '{"url":"https://example.com"}' });
    expect(calls[0]!.method).toBe(method);
    expect(calls[0]!.body).toBe('{"url":"https://example.com"}');
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer tok_1");
    expect(calls[0]!.headers.get("x-tenant-id")).toBe("acme");
  });

  it("sends the body as given, even when it is not valid JSON", async () => {
    const calls = answer(upstream());
    await client().callService({ service: "s", path: "x", method: "POST", body: "not json" });
    expect(calls[0]!.body).toBe("not json");
  });

  it("sends no body (and no content-type) for an empty or missing body", async () => {
    const calls = answer(upstream());
    await client().callService({ service: "s", path: "x", method: "POST", body: "" });
    await client().callService({ service: "s", path: "x", method: "POST" });
    for (const call of calls) {
      expect(call.method).toBe("POST");
      expect(call.body).toBeNull();
      expect(call.headers.has("content-type")).toBe(false);
    }
  });

  it("upper-cases the method", async () => {
    const calls = answer(upstream());
    await client().callService({ service: "s", path: "x", method: "patch", body: "{}" });
    expect(calls[0]!.method).toBe("PATCH");
  });

  it("keeps the query string in the path and strips leading slashes and spaces", async () => {
    const calls = answer(upstream());
    await client().callService({ service: "github", path: "  //search/repositories?q=hub&per_page=5 ", method: "GET" });
    expect(pathOf(calls[0]!)).toBe("/api/services/github/search/repositories?q=hub&per_page=5");
  });

  it("encodes the service name as one path segment", async () => {
    const calls = answer(upstream());
    await client().callService({ service: "my svc/../x", path: "v1", method: "GET" });
    expect(pathOf(calls[0]!)).toBe("/api/services/my%20svc%2F..%2Fx/v1");
  });

  it("calls the service root for an empty path", async () => {
    const calls = answer(upstream());
    await client().callService({ service: "s", path: "", method: "GET" });
    expect(pathOf(calls[0]!)).toBe("/api/services/s/");
  });

  it("returns status, text body, headers and the gateway headers", async () => {
    answer(
      upstream('{"data":1}', {
        status: 201,
        statusText: "Created",
        headers: { "content-type": "application/json", "x-hub-service-account": "Main", "x-hub-attempts": "2", "x-custom": "y" },
      }),
    );
    const result = await client().callService({ service: "s", path: "x", method: "POST", body: "{}" });
    expect(result.status).toBe(201);
    expect(result.statusText).toBe("Created");
    expect(result.body).toBe('{"data":1}');
    expect(result.account).toBe("Main");
    expect(result.attempts).toBe(2);
    expect(result.headers["content-type"]).toBe("application/json");
    expect(result.headers["x-custom"]).toBe("y");
    expect(result.headers["x-hub-attempts"]).toBe("2");
  });

  it.each([
    ["absent", undefined],
    ["zero", "0"],
    ["negative", "-1"],
    ["not a number", "many"],
  ])("attempts is null when x-hub-attempts is %s", async (_label, value) => {
    answer(upstream("", { headers: value === undefined ? {} : { "x-hub-attempts": value } }));
    const result = await client().callService({ service: "s", path: "x", method: "GET" });
    expect(result.attempts).toBeNull();
    expect(result.account).toBeNull();
  });

  it.each([400, 401, 404, 429, 500, 502, 503])("resolves on HTTP %d without throwing or retrying", async (status) => {
    const calls = answer(() => new Response(`upstream said ${status}`, { status, headers: { "x-hub-attempts": "3" } }));
    const result = await client().callService({ service: "s", path: "x", method: "GET" });
    expect(result.status).toBe(status);
    expect(result.body).toBe(`upstream said ${status}`);
    expect(result.attempts).toBe(3);
    expect(calls).toHaveLength(1);
  });

  it("throws on a network error, after a single attempt", async () => {
    const calls = answer(() => Promise.reject(new TypeError("Failed to fetch")));
    await expect(client().callService({ service: "s", path: "x", method: "GET" })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it("measures durationMs as a whole number of milliseconds around the call", async () => {
    answer(() => new Promise((resolve) => setTimeout(() => resolve(new Response("ok")), 60)));
    const result = await client().callService({ service: "s", path: "x", method: "GET" });
    expect(Number.isInteger(result.durationMs)).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(45);
    expect(result.durationMs).toBeLessThan(5_000);
  });
});
