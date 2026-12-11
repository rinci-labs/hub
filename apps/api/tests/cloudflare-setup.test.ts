/**
 * The Cloudflare setup wizard on the real app, driven with app.handle():
 * authorization, the token, target, tunnel, DNS and Turnstile flows against
 * an in-memory fake of the Cloudflare API (no network), the token file in a
 * temp directory, and secrets kept out of responses, stored rows and logs.
 * platform_settings rows live in a Map (PlatformSettingsRepository is patched).
 */
import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { app } = await import("../src/app");
const { resetEnvForTests } = await import("../src/config/env");
const { logger } = await import("../src/libs/logger");
const { useRedisClientForTests } = await import("../src/libs/redis");
const { getSecretBox } = await import("../src/libs/secrets");
const { AuthRepository } = await import("../src/modules/auth/repository");
const { AuthManager } = await import("../src/modules/auth/service");
const { PlatformSettingsRepository } = await import("../src/modules/settings/repository");
const { AuthSettingsStore } = await import("../src/modules/settings/store");
const { AuthSettingsService } = await import("../src/modules/settings/service");
const { resetTurnstileKeysForTests, resolveTurnstileKeys } = await import("../src/modules/settings/turnstile-keys");
const { useCloudflareFetchForTests, tunnelNameFor, widgetNameFor } = await import("../src/modules/cloudflare/service");
const { CLOUDFLARE_TOKEN_AAD, turnstileSecretAad } = await import("../src/modules/cloudflare/repository");

type AuthContext = NonNullable<Awaited<ReturnType<typeof AuthManager.authenticate>>>;

const API_TOKEN = "cfApiToken_0123456789abcdefghijklmnop";
const TUNNEL_TOKEN = "eyJhIjoiYWNjMSIsInQiOiJ0dW5uZWwtc2VjcmV0LXRva2VuIn0";
const WIDGET_SECRET = "0x4AAAAAAAwidget-secret-value";
const SECRET_KEY = "a-tenant-secret-key-for-tests-0123456789";
const HOST = "hub.example.com";

// ------------------------------------------------------------ fake Cloudflare

type Rec = { id: string; type: string; name: string; content: string; proxied: boolean };
type Tunnel = { id: string; name: string; status: string; config_src: string };
type Widget = { sitekey: string; secret: string; name: string; domains: string[]; mode: string };

let cf: {
  tokenStatus: string;
  tunnels: Tunnel[];
  ingress: Record<string, unknown>;
  records: Rec[];
  widgets: Widget[];
  traceIp: string;
  calls: Array<{ method: string; path: string; auth: string | null; body: unknown }>;
  fail?: { status: number; message: string };
};
let nextId = 1;

function freshCloudflare() {
  cf = { tokenStatus: "active", tunnels: [], ingress: {}, records: [], widgets: [], traceIp: "203.0.113.10", calls: [] };
}

const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result });

async function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  if (url.href === "https://1.1.1.1/cdn-cgi/trace") return new Response(`fl=1\nip=${cf.traceIp}\nts=1\n`);
  const path = url.pathname.replace("/client/v4", "");
  cf.calls.push({ method, path, auth: new Headers(init?.headers).get("authorization"), body });
  if (cf.fail) {
    return Response.json(
      { success: false, errors: [{ code: 1000, message: cf.fail.message }], messages: [], result: null },
      { status: cf.fail.status },
    );
  }
  if (new Headers(init?.headers).get("authorization") !== `Bearer ${API_TOKEN}`) {
    return Response.json({ success: false, errors: [{ code: 9109, message: "Invalid access token" }] }, { status: 401 });
  }

  if (path === "/user/tokens/verify") return ok({ id: "tok1", status: cf.tokenStatus });
  if (path === "/accounts") return ok([{ id: "acc1", name: "Acme" }]);
  if (path === "/zones") {
    const zones = [
      { id: "zone1", name: "example.com", account: { id: "acc1", name: "Acme" } },
      { id: "zone2", name: "other.test", account: { id: "acc1", name: "Acme" } },
    ];
    const account = url.searchParams.get("account.id");
    return ok(account ? zones.filter((zone) => zone.account.id === account) : zones);
  }
  if (path === "/accounts/acc1/cfd_tunnel" && method === "GET") {
    return ok(cf.tunnels.filter((tunnel) => tunnel.name === url.searchParams.get("name")));
  }
  if (path === "/accounts/acc1/cfd_tunnel" && method === "POST") {
    const tunnel = { id: `tunnel-${nextId++}`, name: body.name, status: "inactive", config_src: body.config_src };
    cf.tunnels.push(tunnel);
    return ok(tunnel);
  }
  let match = path.match(/^\/accounts\/acc1\/cfd_tunnel\/([^/]+)\/configurations$/);
  if (match && method === "PUT") {
    cf.ingress[match[1]!] = body;
    return ok({ tunnel_id: match[1] });
  }
  match = path.match(/^\/accounts\/acc1\/cfd_tunnel\/([^/]+)\/token$/);
  if (match) return ok(TUNNEL_TOKEN);
  if (path === "/zones/zone1/dns_records" && method === "GET") {
    return ok(cf.records.filter((record) => record.name === url.searchParams.get("name")));
  }
  if (path === "/zones/zone1/dns_records" && method === "POST") {
    const record = { id: `rec-${nextId++}`, type: body.type, name: body.name, content: body.content, proxied: body.proxied };
    cf.records.push(record);
    return ok(record);
  }
  match = path.match(/^\/zones\/zone1\/dns_records\/([^/]+)$/);
  if (match && method === "PATCH") {
    const record = cf.records.find((item) => item.id === match![1])!;
    Object.assign(record, { type: body.type, content: body.content, proxied: body.proxied });
    return ok(record);
  }
  if (path === "/accounts/acc1/challenges/widgets" && method === "GET") {
    return ok(cf.widgets.map(({ secret: _secret, ...widget }) => widget));
  }
  if (path === "/accounts/acc1/challenges/widgets" && method === "POST") {
    const widget = { sitekey: `0xSITE${nextId++}`, secret: WIDGET_SECRET, ...body };
    cf.widgets.push(widget);
    return ok(widget);
  }
  match = path.match(/^\/accounts\/acc1\/challenges\/widgets\/([^/]+)$/);
  if (match) return ok(cf.widgets.find((widget) => widget.sitekey === match![1]));
  return Response.json({ success: false, errors: [{ code: 7003, message: `No route for ${method} ${path}` }] }, { status: 404 });
}

// ------------------------------------------------------------ app harness

const rows = new Map<string, Record<string, unknown>>();
const originalRepository = { ...PlatformSettingsRepository };
const originalAuthenticate = AuthManager.authenticate;
const originalRecordUsage = AuthRepository.recordUsage;
const originalRecordLog = AuthRepository.recordLog;
const originalLogger = { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug };

let caller: AuthContext;
let auditLogs: Array<Parameters<typeof AuthRepository.recordLog>[0]> = [];
let logLines: unknown[][] = [];
let tempDir = "";
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  resetEnvForTests();
}

// Fresh ids per test: the per-user and per-tenant request limits are in
// memory and shared with every other test file in the process.
let userId = crypto.randomUUID();
let tenantId = crypto.randomUUID();

function as(role: "admin" | "manager" | "user", method: "session" | "api_key" | "service_key" = "session"): AuthContext {
  return {
    user: { id: userId, email: "a@acme.test", role },
    method,
    provider: "better-auth",
    scopes: method === "api_key" ? ["*"] : ["user"],
    tenant: { id: tenantId, slug: "acme", name: "Acme", role: "owner", settings: {} },
  } as AuthContext;
}

async function call(method: string, path: string, json?: unknown, auth = true) {
  const headers: Record<string, string> = auth ? { authorization: "Bearer hub_test_caller" } : {};
  if (json !== undefined) headers["content-type"] = "application/json";
  const response = await app.handle(
    new Request(`http://localhost/api/setup/cloudflare${path}`, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
    }),
  );
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : null };
}

const tokenFile = () => join(tempDir, "cloudflared", "token");

async function connectAndTarget(hostname = HOST) {
  expect((await call("POST", "/token", { apiToken: API_TOKEN })).status).toBe(200);
  const target = await call("POST", "/target", { accountId: "acc1", zoneId: "zone1", hostname });
  expect(target.status).toBe(200);
  return target;
}

beforeAll(() => {
  const capture = (...args: unknown[]) => {
    logLines.push(args);
  };
  logger.info = capture as typeof logger.info;
  logger.warn = capture as typeof logger.warn;
  logger.error = capture as typeof logger.error;
  logger.debug = capture as typeof logger.debug;
});

beforeEach(() => {
  userId = crypto.randomUUID();
  tenantId = crypto.randomUUID();
  rows.clear();
  freshCloudflare();
  auditLogs = [];
  logLines = [];
  tempDir = mkdtempSync(join(tmpdir(), "hub-cf-"));
  setEnv("TENANT_SECRET_KEY", SECRET_KEY);
  setEnv("CLOUDFLARE_TUNNEL_TOKEN_FILE", tokenFile());
  setEnv("BETTER_AUTH_URL", "http://localhost:8080");
  setEnv("TURNSTILE_SITE_KEY", undefined);
  setEnv("TURNSTILE_SECRET_KEY", undefined);
  PlatformSettingsRepository.get = async (key) => {
    const value = rows.get(key);
    return value ? { value: structuredClone(value), updatedAt: new Date() } : null;
  };
  PlatformSettingsRepository.set = async (key, value) => {
    rows.set(key, structuredClone(value));
  };
  AuthSettingsStore.setForTests(null);
  resetTurnstileKeysForTests();
  useCloudflareFetchForTests(fakeFetch);
  useRedisClientForTests(null);
  caller = as("admin");
  AuthManager.authenticate = async (request: Request) => (request.headers.get("authorization") ? caller : null);
  AuthRepository.recordUsage = async () => {};
  AuthRepository.recordLog = async (entry) => {
    auditLogs.push(entry);
  };
});

afterEach(() => {
  Object.assign(PlatformSettingsRepository, originalRepository);
  AuthManager.authenticate = originalAuthenticate;
  AuthRepository.recordUsage = originalRecordUsage;
  AuthRepository.recordLog = originalRecordLog;
  useCloudflareFetchForTests(undefined);
  useRedisClientForTests(undefined);
  AuthSettingsStore.setForTests(null);
  resetTurnstileKeysForTests();
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  resetEnvForTests();
  rmSync(tempDir, { recursive: true, force: true });
});

afterAll(() => {
  Object.assign(logger, originalLogger);
});

/** No secret anywhere a person or a log reader could see it. */
function expectNoSecrets(...texts: string[]) {
  const everything = [...texts, JSON.stringify(logLines), JSON.stringify(auditLogs)].join("\n");
  for (const secret of [API_TOKEN, TUNNEL_TOKEN, WIDGET_SECRET]) expect(everything).not.toContain(secret);
}

// ------------------------------------------------------------ authorization

describe("authorization", () => {
  const routes: Array<[string, string, unknown?]> = [
    ["GET", ""],
    ["POST", "/token", { apiToken: API_TOKEN }],
    ["DELETE", "/token"],
    ["POST", "/target", { accountId: "acc1", zoneId: "zone1", hostname: HOST }],
    ["POST", "/tunnel"],
    ["POST", "/dns", {}],
    ["POST", "/turnstile"],
  ];

  it("answers 401 without credentials", async () => {
    for (const [method, path, body] of routes) {
      expect((await call(method, path, body, false)).status).toBe(401);
    }
    expect(cf.calls).toHaveLength(0);
  });

  it("answers 403 for API keys, even a platform admin's with every scope", async () => {
    caller = as("admin", "api_key");
    for (const [method, path, body] of routes) {
      const response = await call(method, path, body);
      expect(response.status).toBe(403);
      expect(response.body.message).toContain("not an API key");
    }
    expect(cf.calls).toHaveLength(0);
    expect(rows.size).toBe(0);
  });

  it("answers 403 for signed-in users who are not platform admins", async () => {
    caller = as("user");
    for (const [method, path, body] of routes) expect((await call(method, path, body)).status).toBe(403);
    expect(cf.calls).toHaveLength(0);
  });

  it("allows the service key and platform managers", async () => {
    caller = as("admin", "service_key");
    expect((await call("GET", "")).status).toBe(200);
    caller = as("manager");
    expect((await call("GET", "")).status).toBe(200);
  });
});

// ------------------------------------------------------------ status

describe("GET /", () => {
  it("reports an empty setup with the public URL", async () => {
    const response = await call("GET", "");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      connected: false,
      account: null,
      zone: null,
      hostname: null,
      tunnel: null,
      dns: null,
      turnstile: null,
      tunnelTokenWritten: false,
      publicUrl: "http://localhost:8080",
      publicUrlMatchesHostname: false,
      nextSteps: [],
    });
  });

  it("gives the .env lines and the compose command until PUBLIC_URL matches", async () => {
    await connectAndTarget();
    let status = (await call("GET", "")).body;
    expect(status.publicUrlMatchesHostname).toBe(false);
    expect(status.nextSteps).toEqual([`PUBLIC_URL=https://${HOST}`, "docker compose --profile tunnel up -d"]);

    setEnv("BETTER_AUTH_URL", `https://${HOST}`);
    status = (await call("GET", "")).body;
    expect(status.publicUrl).toBe(`https://${HOST}`);
    expect(status.publicUrlMatchesHostname).toBe(true);
    expect(status.nextSteps).toEqual([]);
  });
});

// ------------------------------------------------------------ token

describe("POST /token and DELETE /token", () => {
  it("verifies the token, stores it encrypted and lists accounts and zones", async () => {
    const response = await call("POST", "/token", { apiToken: `  ${API_TOKEN}  ` });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      accounts: [{ id: "acc1", name: "Acme" }],
      zones: [
        { id: "zone1", name: "example.com", accountId: "acc1" },
        { id: "zone2", name: "other.test", accountId: "acc1" },
      ],
    });
    expect(cf.calls[0]).toMatchObject({ method: "GET", path: "/user/tokens/verify", auth: `Bearer ${API_TOKEN}` });

    const stored = rows.get("cloudflare")!;
    expect(JSON.stringify(stored)).not.toContain(API_TOKEN);
    const box = getSecretBox(SECRET_KEY)!;
    expect(box.decrypt(String(stored.apiToken), CLOUDFLARE_TOKEN_AAD)).toBe(API_TOKEN);
    expect(() => box.decrypt(String(stored.apiToken), "other-aad")).toThrow();

    expect((await call("GET", "")).body.connected).toBe(true);
    expect(auditLogs.map((entry) => entry.message)).toEqual(["platform.cloudflare_token_connected"]);
    expectNoSecrets(response.text);
  });

  it("refuses a token Cloudflare rejects with 400 and Cloudflare's message, storing nothing", async () => {
    const response = await call("POST", "/token", { apiToken: "wrongToken_0123456789abcdefghijkl" });
    expect(response.status).toBe(400);
    expect(response.body.message).toContain("Invalid access token");
    expect(response.text).not.toContain("wrongToken_0123456789abcdefghijkl");
    expect(rows.has("cloudflare")).toBe(false);
  });

  it("refuses an inactive token", async () => {
    cf.tokenStatus = "expired";
    const response = await call("POST", "/token", { apiToken: API_TOKEN });
    expect(response.status).toBe(400);
    expect(response.body.message).toContain("expired");
    expect(rows.has("cloudflare")).toBe(false);
  });

  it("refuses malformed tokens without echoing them", async () => {
    for (const apiToken of ["short", "has spaces in it but is long enough", "x".repeat(401)]) {
      const response = await call("POST", "/token", { apiToken });
      expect(response.status).toBe(400);
      expect(response.text).not.toContain(apiToken);
    }
    expect(cf.calls).toHaveLength(0);
  });

  it("answers 502 when Cloudflare fails", async () => {
    cf.fail = { status: 500, message: "Internal server error at Cloudflare" };
    const response = await call("POST", "/token", { apiToken: API_TOKEN });
    expect(response.status).toBe(502);
    expect(response.body.message).toContain("Internal server error at Cloudflare");
    expectNoSecrets(response.text);
  });

  it("answers 503 without TENANT_SECRET_KEY", async () => {
    setEnv("TENANT_SECRET_KEY", undefined);
    expect((await call("POST", "/token", { apiToken: API_TOKEN })).status).toBe(503);
    expect(rows.has("cloudflare")).toBe(false);
  });

  it("DELETE forgets the token and keeps the rest", async () => {
    await connectAndTarget();
    const response = await call("DELETE", "/token");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ connected: false, hostname: HOST, zone: { id: "zone1", name: "example.com" } });
    expect(rows.get("cloudflare")!.apiToken).toBeUndefined();
    expect((await call("POST", "/tunnel")).body.message).toContain("Connect a Cloudflare API token first");
    expect(auditLogs.at(-1)!.message).toBe("platform.cloudflare_token_removed");
  });
});

// ------------------------------------------------------------ target

describe("POST /target", () => {
  it("needs a connected token", async () => {
    const response = await call("POST", "/target", { accountId: "acc1", zoneId: "zone1", hostname: HOST });
    expect(response.status).toBe(400);
    expect(response.body.message).toContain("Connect a Cloudflare API token first");
  });

  it("accepts the apex or a subdomain, normalised", async () => {
    await call("POST", "/token", { apiToken: API_TOKEN });
    let response = await call("POST", "/target", { accountId: "acc1", zoneId: "zone1", hostname: "Hub.Example.com." });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      account: { id: "acc1", name: "Acme" },
      zone: { id: "zone1", name: "example.com" },
      hostname: HOST,
    });
    response = await call("POST", "/target", { accountId: "acc1", zoneId: "zone1", hostname: "example.com" });
    expect(response.body.hostname).toBe("example.com");
    expect(auditLogs.filter((entry) => entry.message === "platform.cloudflare_target_set")).toHaveLength(2);
  });

  it("refuses a hostname outside the zone, an unknown zone or account, and invalid names", async () => {
    await call("POST", "/token", { apiToken: API_TOKEN });
    const cases = [
      { accountId: "acc1", zoneId: "zone1", hostname: "hub.notexample.com" },
      { accountId: "acc1", zoneId: "zone1", hostname: "badexample.com" },
      { accountId: "acc1", zoneId: "zone1", hostname: "*.example.com" },
      { accountId: "acc1", zoneId: "zone9", hostname: HOST },
      { accountId: "acc9", zoneId: "zone1", hostname: HOST },
    ];
    for (const body of cases) expect((await call("POST", "/target", body)).status).toBe(400);
    expect(rows.get("cloudflare")!.hostname).toBeUndefined();
  });
});

// ------------------------------------------------------------ tunnel

describe("POST /tunnel", () => {
  it("needs a target", async () => {
    await call("POST", "/token", { apiToken: API_TOKEN });
    expect((await call("POST", "/tunnel")).body.message).toContain("Choose the account, zone and hostname first");
  });

  it("creates the tunnel, its ingress, a proxied CNAME and writes the token file", async () => {
    await connectAndTarget();
    const response = await call("POST", "/tunnel");
    expect(response.status).toBe(200);

    expect(cf.tunnels).toHaveLength(1);
    const tunnel = cf.tunnels[0]!;
    expect(tunnel).toMatchObject({ name: tunnelNameFor(HOST), config_src: "cloudflare" });
    expect(tunnel.name).toBe("rinci-hub-hub-example-com");
    expect(cf.ingress[tunnel.id]).toEqual({
      config: { ingress: [{ hostname: HOST, service: "http://web:8080" }, { service: "http_status:404" }] },
    });
    expect(cf.records).toEqual([
      { id: expect.any(String), type: "CNAME", name: HOST, content: `${tunnel.id}.cfargotunnel.com`, proxied: true },
    ]);
    expect(readFileSync(tokenFile(), "utf8")).toBe(TUNNEL_TOKEN);
    if (process.platform !== "win32") {
      expect(statSync(tokenFile()).mode & 0o777).toBe(0o600);
      expect(statSync(join(tempDir, "cloudflared")).mode & 0o777).toBe(0o700);
    }
    // The connector still has to be started with the tunnel profile.
    expect(response.body.nextSteps).toEqual([`PUBLIC_URL=https://${HOST}`, "docker compose --profile tunnel up -d"]);

    expect(response.body).toMatchObject({
      tunnel: { id: tunnel.id, name: tunnel.name, status: "inactive" },
      dns: { type: "CNAME", content: `${tunnel.id}.cfargotunnel.com`, proxied: true },
      tunnelTokenWritten: true,
    });
    expect(auditLogs.at(-1)).toMatchObject({
      message: "platform.cloudflare_tunnel_configured",
      metadata: { tunnelId: tunnel.id, reused: false, dns: "created" },
    });
    expectNoSecrets(response.text, JSON.stringify([...rows.values()]));
  });

  it("keeps the compose step while the tunnel was not healthy, even once PUBLIC_URL matches", async () => {
    setEnv("BETTER_AUTH_URL", `https://${HOST}`);
    await connectAndTarget();
    let response = await call("POST", "/tunnel");
    expect(response.body.nextSteps).toEqual(["docker compose --profile tunnel up -d"]);
    cf.tunnels[0]!.status = "healthy";
    response = await call("POST", "/tunnel");
    expect(response.body.tunnel.status).toBe("healthy");
    expect(response.body.nextSteps).toEqual([]);
  });

  it("reuses the tunnel and updates an existing CNAME", async () => {
    await connectAndTarget();
    cf.tunnels.push({ id: "existing", name: tunnelNameFor(HOST), status: "healthy", config_src: "cloudflare" });
    cf.records.push({ id: "old-cname", type: "CNAME", name: HOST, content: "somewhere.else", proxied: false });
    const response = await call("POST", "/tunnel");
    expect(response.status).toBe(200);
    expect(cf.tunnels).toHaveLength(1);
    expect(cf.calls.some((entry) => entry.method === "POST" && entry.path.endsWith("/cfd_tunnel"))).toBe(false);
    expect(cf.records).toEqual([
      { id: "old-cname", type: "CNAME", name: HOST, content: "existing.cfargotunnel.com", proxied: true },
    ]);
    expect(response.body.tunnel).toEqual({ id: "existing", name: tunnelNameFor(HOST), status: "healthy" });
    expect(auditLogs.at(-1)!.metadata).toMatchObject({ reused: true, dns: "updated" });

    // Running it again changes nothing in DNS.
    const patches = () => cf.calls.filter((entry) => entry.method === "PATCH").length;
    const before = patches();
    expect((await call("POST", "/tunnel")).status).toBe(200);
    expect(patches()).toBe(before);
    expect(auditLogs.at(-1)!.metadata).toMatchObject({ dns: "unchanged" });
  });

  it("answers 409 when A or AAAA records exist for the hostname, creating nothing", async () => {
    await connectAndTarget();
    cf.records.push({ id: "a1", type: "A", name: HOST, content: "203.0.113.1", proxied: true });
    const response = await call("POST", "/tunnel");
    expect(response.status).toBe(409);
    expect(response.body.message).toContain("already has A records");
    expect(cf.tunnels).toHaveLength(0);
  });

  it("answers 409 for a same-named tunnel that is configured locally", async () => {
    await connectAndTarget();
    cf.tunnels.push({ id: "local", name: tunnelNameFor(HOST), status: "healthy", config_src: "local" });
    expect((await call("POST", "/tunnel")).status).toBe(409);
  });

  it("answers 500 with a clear message when the token file cannot be written", async () => {
    await connectAndTarget();
    writeFileSync(join(tempDir, "cloudflared"), "a file where the directory should be");
    const response = await call("POST", "/tunnel");
    expect(response.status).toBe(500);
    expect(response.body.message).toContain("Could not write the tunnel token");
    expectNoSecrets(response.text);
  });
});

// ------------------------------------------------------------ dns

describe("POST /dns", () => {
  it("creates an A record for an IPv4 address, proxied by default", async () => {
    await connectAndTarget();
    const response = await call("POST", "/dns", { ip: "203.0.113.20" });
    expect(response.status).toBe(200);
    expect(cf.records).toEqual([{ id: expect.any(String), type: "A", name: HOST, content: "203.0.113.20", proxied: true }]);
    expect(response.body.dns).toMatchObject({ type: "A", content: "203.0.113.20", proxied: true });
    expect(response.body.nextSteps).toEqual([
      `PUBLIC_URL=https://${HOST}`,
      `SITE_ADDRESS=${HOST}`,
      "docker compose -f compose.yaml -f compose.tls.yaml up -d",
    ]);
    expect(auditLogs.at(-1)).toMatchObject({ message: "platform.cloudflare_dns_configured", metadata: { type: "A", dns: "created" } });
  });

  it("creates an AAAA record for an IPv6 address and updates it in place", async () => {
    await connectAndTarget();
    let response = await call("POST", "/dns", { ip: "2606:4700:4700::1111", proxied: false });
    expect(response.status).toBe(200);
    expect(cf.records).toEqual([
      { id: expect.any(String), type: "AAAA", name: HOST, content: "2606:4700:4700::1111", proxied: false },
    ]);
    const id = cf.records[0]!.id;
    response = await call("POST", "/dns", { ip: "2606:4700:4700::1001" });
    expect(response.status).toBe(200);
    expect(cf.records).toEqual([{ id, type: "AAAA", name: HOST, content: "2606:4700:4700::1001", proxied: true }]);
    expect(response.body.dns).toEqual({ id, type: "AAAA", content: "2606:4700:4700::1001", proxied: true });
    expect(auditLogs.at(-1)!.metadata).toMatchObject({ dns: "updated" });
  });

  it("leaves records of the other address family alone", async () => {
    await connectAndTarget();
    cf.records.push({ id: "a1", type: "A", name: HOST, content: "203.0.113.1", proxied: true });
    expect((await call("POST", "/dns", { ip: "2606:4700:4700::1111" })).status).toBe(200);
    expect(cf.records.map((record) => record.type).sort()).toEqual(["A", "AAAA"]);
  });

  it("detects the public IP when none is given", async () => {
    await connectAndTarget();
    cf.traceIp = "198.51.100.7";
    const response = await call("POST", "/dns", {});
    expect(response.status).toBe(200);
    expect(cf.records[0]).toMatchObject({ type: "A", content: "198.51.100.7" });
  });

  it("answers 409 when the hostname has a CNAME", async () => {
    await connectAndTarget();
    cf.records.push({ id: "c1", type: "CNAME", name: HOST, content: "x.cfargotunnel.com", proxied: true });
    const response = await call("POST", "/dns", { ip: "203.0.113.20" });
    expect(response.status).toBe(409);
    expect(response.body.message).toContain("has a CNAME record");
    expect(cf.records).toHaveLength(1);
  });

  it("answers 409 for several records of the same type", async () => {
    await connectAndTarget();
    cf.records.push({ id: "a1", type: "A", name: HOST, content: "203.0.113.1", proxied: true });
    cf.records.push({ id: "a2", type: "A", name: HOST, content: "203.0.113.2", proxied: true });
    expect((await call("POST", "/dns", { ip: "203.0.113.3" })).status).toBe(409);
  });

  it("refuses invalid and private addresses", async () => {
    await connectAndTarget();
    for (const ip of ["not-an-ip", "10.0.0.5", "127.0.0.1", "::1", "fd00::1"]) {
      expect((await call("POST", "/dns", { ip })).status).toBe(400);
    }
    expect(cf.records).toHaveLength(0);
  });
});

// ------------------------------------------------------------ turnstile

describe("POST /turnstile", () => {
  it("creates a widget, stores its secret encrypted, resolves the keys and turns the setting on", async () => {
    await connectAndTarget();
    expect(AuthSettingsStore.current().turnstile).toBe(false);
    const response = await call("POST", "/turnstile");
    expect(response.status).toBe(200);

    expect(cf.widgets).toHaveLength(1);
    const widget = cf.widgets[0]!;
    expect(widget).toMatchObject({ name: widgetNameFor(HOST), domains: [HOST], mode: "managed" });
    expect(response.body.turnstile).toEqual({ siteKey: widget.sitekey });

    const stored = rows.get("cloudflare")!.turnstile as { siteKey: string; secret: string };
    expect(stored.siteKey).toBe(widget.sitekey);
    expect(stored.secret).not.toContain(WIDGET_SECRET);
    expect(getSecretBox(SECRET_KEY)!.decrypt(stored.secret, turnstileSecretAad(widget.sitekey))).toBe(WIDGET_SECRET);

    expect(resolveTurnstileKeys()).toEqual({ siteKey: widget.sitekey, secretKey: WIDGET_SECRET, source: "cloudflare" });
    expect(rows.get("auth")).toMatchObject({ turnstile: true });
    expect(AuthSettingsStore.current().turnstile).toBe(true);
    expect((await AuthSettingsService.publicConfig()).turnstileSiteKey).toBe(widget.sitekey);
    expect(auditLogs.at(-1)).toMatchObject({ message: "platform.cloudflare_turnstile_configured", metadata: { reused: false } });
    expectNoSecrets(response.text, JSON.stringify(rows.get("auth")));
  });

  it("reuses a widget with the same name that allows the hostname, reading its secret", async () => {
    await connectAndTarget();
    cf.widgets.push({ sitekey: "0xEXISTING", secret: WIDGET_SECRET, name: widgetNameFor(HOST), domains: [HOST], mode: "managed" });
    const response = await call("POST", "/turnstile");
    expect(response.status).toBe(200);
    expect(cf.widgets).toHaveLength(1);
    expect(cf.calls.some((entry) => entry.method === "GET" && entry.path.endsWith("/widgets/0xEXISTING"))).toBe(true);
    expect(response.body.turnstile).toEqual({ siteKey: "0xEXISTING" });
    expect(resolveTurnstileKeys()?.secretKey).toBe(WIDGET_SECRET);
    expectNoSecrets(response.text);
  });

  it("answers 409 for a same-named widget that does not allow the hostname", async () => {
    await connectAndTarget();
    cf.widgets.push({ sitekey: "0xOTHER", secret: WIDGET_SECRET, name: widgetNameFor(HOST), domains: ["elsewhere.test"], mode: "managed" });
    expect((await call("POST", "/turnstile")).status).toBe(409);
    expect(rows.get("auth")).toBeUndefined();
  });

  it("keeps the existing sign-in overrides when switching Turnstile on", async () => {
    rows.set("auth", { signUp: false });
    await connectAndTarget();
    await call("POST", "/turnstile");
    expect(rows.get("auth")).toEqual({ signUp: false, turnstile: true });
  });

  it("says env keys win when they are set", async () => {
    setEnv("TURNSTILE_SITE_KEY", "env-site");
    setEnv("TURNSTILE_SECRET_KEY", "env-secret");
    await connectAndTarget();
    const response = await call("POST", "/turnstile");
    expect(response.body.nextSteps.at(-1)).toContain("Remove TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY");
    expect(resolveTurnstileKeys()).toMatchObject({ siteKey: "env-site", source: "env" });
  });
});

describe("secrets in logs", () => {
  it("never logs the API token, tunnel token or widget secret through a full run", async () => {
    await connectAndTarget();
    const responses = [await call("POST", "/tunnel"), await call("GET", ""), await call("POST", "/turnstile")];
    cf.fail = { status: 400, message: "Bad request" };
    responses.push(await call("POST", "/dns", { ip: "203.0.113.20" }));
    expect(logLines.length).toBeGreaterThan(0);
    expectNoSecrets(...responses.map((response) => response.text));
  });
});
