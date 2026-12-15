/**
 * Branding set in the dashboard: GET /api/branding (public) and
 * GET/PUT /api/settings/branding (signed-in platform admins). The
 * platform_settings repository is replaced by an in-memory row.
 */
import "./support/eden-env";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { app } from "../src/app";
import { useRedisClientForTests } from "../src/libs/redis";
import { AuthRepository } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext, UserRole } from "../src/modules/auth/types";
import { MAX_BRANDING_IMAGE_CHARS } from "../src/modules/settings/branding";
import { PlatformSettingsRepository } from "../src/modules/settings/repository";

let caller: AuthContext;
let rows = new Map<string, { value: Record<string, unknown>; updatedAt: Date }>();
let logs: Array<Parameters<typeof AuthRepository.recordLog>[0]> = [];

const original = {
  get: PlatformSettingsRepository.get,
  set: PlatformSettingsRepository.set,
  authenticate: AuthManager.authenticate,
  recordUsage: AuthRepository.recordUsage,
  recordLog: AuthRepository.recordLog,
};

function as(role: UserRole, method: AuthContext["method"] = "session"): AuthContext {
  return {
    user: { id: `user-${role}`, email: `${role}@acme.test`, role },
    method,
    provider: "better-auth",
    scopes: ["*"],
    tenant: { id: "11111111-1111-4111-8111-111111111111", slug: "acme", name: "Acme", role: "owner", settings: {} },
  };
}

function call(method: string, path: string, body?: unknown, signedIn = true) {
  return app.handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: {
        ...(signedIn ? { authorization: "Bearer test" } : {}),
        "content-type": "application/json",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

const PNG = `data:image/png;base64,${"iVBORw0KGgo".padEnd(64, "A")}`;

beforeAll(() => {
  useRedisClientForTests(null);
  AuthManager.authenticate = (async () => caller) as typeof AuthManager.authenticate;
  AuthRepository.recordUsage = (async () => undefined) as typeof AuthRepository.recordUsage;
  AuthRepository.recordLog = (async (input) => {
    logs.push(input);
  }) as typeof AuthRepository.recordLog;
  PlatformSettingsRepository.get = async (key) => rows.get(key) ?? null;
  PlatformSettingsRepository.set = async (key, value) => {
    rows.set(key, { value, updatedAt: new Date("2026-12-15T10:00:00Z") });
  };
});

afterAll(() => {
  useRedisClientForTests(undefined);
  Object.assign(PlatformSettingsRepository, { get: original.get, set: original.set });
  AuthManager.authenticate = original.authenticate;
  AuthRepository.recordUsage = original.recordUsage;
  AuthRepository.recordLog = original.recordLog;
});

beforeEach(() => {
  rows = new Map();
  logs = [];
  caller = as("admin");
});

describe("branding settings", () => {
  it("serves nothing until set, publicly and uncached", async () => {
    const response = await call("GET", "/branding", undefined, false);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ branding: {}, updatedAt: null });
  });

  it("lets an admin store branding, which the public route then serves", async () => {
    const body = {
      name: "  Mulfu  ",
      tagline: "Mail for Mulfu",
      markUrl: PNG,
      logoUrl: "https://cdn.example.com/logo.svg",
      colors: { signal: "#22c55e" },
      corners: "round",
      landing: { enabled: false },
    };
    const saved = await call("PUT", "/settings/branding", body);
    expect(saved.status).toBe(200);
    const view = (await saved.json()) as { branding: Record<string, unknown>; updatedAt: string };
    expect(view.branding).toMatchObject({ name: "Mulfu", markUrl: PNG, corners: "round", landing: { enabled: false } });
    expect(view.updatedAt).toBe("2026-12-15T10:00:00.000Z");

    const open = (await (await call("GET", "/branding", undefined, false)).json()) as { branding: Record<string, unknown> };
    expect(open.branding).toEqual(view.branding);
    expect(logs[0]).toMatchObject({ message: "platform.branding_updated" });
    // The image is not copied into the log.
    expect(JSON.stringify(logs[0])).not.toContain("base64");
  });

  it("replaces the whole value, and {} resets it", async () => {
    await call("PUT", "/settings/branding", { name: "A", tagline: "B" });
    await call("PUT", "/settings/branding", { name: "C" });
    expect(rows.get("branding")?.value).toEqual({ name: "C" });
    await call("PUT", "/settings/branding", { colors: {} });
    expect(rows.get("branding")?.value).toEqual({});
  });

  it("refuses bad values", async () => {
    for (const body of [
      { markUrl: "data:text/html;base64,PGgxPg==" },
      { markUrl: "javascript:alert(1)" },
      { logoUrl: "//evil.example/logo.png" },
      { logoUrl: `data:image/png;base64,${"A".repeat(MAX_BRANDING_IMAGE_CHARS)}` },
      { colors: { signal: "red; background:url(x)" } },
      { colors: { accent: "#fff" } },
      { corners: "pill" },
      { name: "x".repeat(61) },
      { footer: { label: "x" } },
    ]) {
      expect((await call("PUT", "/settings/branding", body)).status).toBe(400);
    }
    expect(rows.size).toBe(0);
  });

  it("is for signed-in platform admins only", async () => {
    caller = as("user");
    expect((await call("GET", "/settings/branding")).status).toBe(403);
    expect((await call("PUT", "/settings/branding", { name: "x" })).status).toBe(403);
    caller = as("admin", "api_key");
    expect((await call("PUT", "/settings/branding", { name: "x" })).status).toBe(403);
    caller = as("admin");
    expect((await call("GET", "/settings/branding")).status).toBe(200);
    expect(rows.size).toBe(0);
  });

  it("ignores a stored value that no longer validates", async () => {
    rows.set("branding", { value: { name: "ok", corners: "blob" }, updatedAt: new Date("2026-12-15T10:00:00Z") });
    const open = (await (await call("GET", "/branding", undefined, false)).json()) as { branding: unknown };
    expect(open.branding).toEqual({});
  });
});
