import { afterEach, describe, expect, it } from "bun:test";

import { ApiClient } from "@/api";
import { curlExample, filterKeys, relativeTime, resolveExpiry } from "@/dashboard/api-keys-page";
import {
  canSeeAllKeys,
  createApiKey,
  grantableScopes,
  listApiKeys,
  renewApiKey,
  revokeApiKey,
  updateApiKey,
  type ApiKeySummary,
} from "@/keys-api";
import { json, pathOf, stubFetch, type FetchStub } from "../logic/fetch-stub";
import { adminSession, apiKeySession, memberSession } from "../pages-build/render-page";

const BASE = "https://hub.example.test";
let stub: FetchStub | undefined;

afterEach(() => {
  stub?.restore();
  stub = undefined;
});

describe("keys-api client calls", () => {
  it("send the right method, path, body, token and tenant", async () => {
    stub = stubFetch(() => json({ ok: true }));
    const client = new ApiClient(BASE, "tok_1", "acme");
    await listApiKeys(client);
    await listApiKeys(client, { all: true });
    await createApiKey(client, { name: "a", scopes: ["user"], expiresAt: null });
    await updateApiKey(client, "k/1", { name: "b" });
    await renewApiKey(client, "k1");
    await revokeApiKey(client, "k1");

    expect(stub.calls.map((call) => `${call.method} ${pathOf(call)}`)).toEqual([
      "GET /api/auth/api-keys",
      "GET /api/auth/api-keys?all=true",
      "POST /api/auth/api-keys",
      "PATCH /api/auth/api-keys/k%2F1",
      "POST /api/auth/api-keys/k1/renew",
      "DELETE /api/auth/api-keys/k1",
    ]);
    expect(JSON.parse(stub.calls[2]!.body!)).toEqual({ name: "a", scopes: ["user"], expiresAt: null });
    expect(JSON.parse(stub.calls[3]!.body!)).toEqual({ name: "b" });
    for (const call of stub.calls) {
      expect(call.headers.get("authorization")).toBe("Bearer tok_1");
      expect(call.headers.get("x-tenant-id")).toBe("acme");
    }
  });

  it("raise the API's error message", async () => {
    stub = stubFetch(() => json({ error: { message: "API key not found" } }, { status: 404 }));
    await expect(updateApiKey(new ApiClient(BASE, "tok"), "x", { name: "y" })).rejects.toThrow("API key not found");
  });
});

describe("permissions", () => {
  it("offers * to platform admins only", () => {
    expect(grantableScopes(adminSession())).not.toContain("*");
    expect(grantableScopes({ ...memberSession(), platformAdmin: true })).toContain("*");
    expect(grantableScopes(memberSession())).toEqual([
      "user",
      "emails:send",
      "tasks:enqueue",
      "ai:invoke",
      "workflows:run",
      "services:invoke",
    ]);
  });

  it("limits API key sessions to their own scopes", () => {
    expect(grantableScopes(apiKeySession(["user", "emails:send"]))).toEqual(["user", "emails:send"]);
    expect(grantableScopes(apiKeySession(["*"]))).not.toContain("*");
    expect(grantableScopes(apiKeySession(["*"]))).toHaveLength(6);
  });

  it("lets tenant owners, admins and platform admins see every key", () => {
    expect(canSeeAllKeys(adminSession())).toBe(true);
    expect(canSeeAllKeys(memberSession())).toBe(false);
    expect(canSeeAllKeys({ ...memberSession(), platformAdmin: true })).toBe(true);
  });
});

describe("page helpers", () => {
  const now = Date.parse("2026-06-15T12:00:00Z");

  it("resolves expiry choices", () => {
    expect(resolveExpiry("keep", "", now)).toEqual({ value: undefined });
    expect(resolveExpiry("never", "", now)).toEqual({ value: null });
    expect(resolveExpiry("30", "", now)).toEqual({ value: new Date(now + 30 * 86_400_000).toISOString() });
    expect(resolveExpiry("custom", "", now)).toEqual({ error: "Pick a date." });
    expect(resolveExpiry("custom", "2026-01-01", now)).toEqual({ error: "Pick a date in the future." });
    const future = resolveExpiry("custom", "2026-07-01", now);
    expect("value" in future && typeof future.value === "string").toBe(true);
  });

  it("formats relative times", () => {
    expect(relativeTime(new Date(now - 30_000).toISOString(), now)).toBe("just now");
    expect(relativeTime(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe("3 hours ago");
    expect(relativeTime(new Date(now + 2 * 7 * 86_400_000).toISOString(), now)).toBe("in 2 weeks");
  });

  it("filters by status and search over name, prefix, owner and scopes", () => {
    const base: ApiKeySummary = {
      id: "1",
      name: "alpha",
      keyPrefix: "hub_aaaa",
      scopes: ["emails:send"],
      createdAt: "2026-01-01T00:00:00Z",
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
      status: "active",
      owner: { id: "u", email: "ann@example.com", name: null },
    };
    const keys = [
      base,
      { ...base, id: "2", name: "beta", status: "revoked" as const, owner: { id: "v", email: "bob@example.com", name: "Bob" } },
    ];
    expect(filterKeys(keys, "all", "").map((key) => key.id)).toEqual(["1", "2"]);
    expect(filterKeys(keys, "revoked", "").map((key) => key.id)).toEqual(["2"]);
    expect(filterKeys(keys, "all", "BOB").map((key) => key.id)).toEqual(["2"]);
    expect(filterKeys(keys, "all", "hub_aaaa").map((key) => key.id)).toEqual(["1", "2"]);
    expect(filterKeys(keys, "active", "emails").map((key) => key.id)).toEqual(["1"]);
  });

  it("builds a curl example that fits the key's scopes and never embeds a token", () => {
    expect(curlExample(["emails:send"])).toContain("/api/emails");
    expect(curlExample(["user"])).toContain("/api/auth/me");
    expect(curlExample(["*"])).toContain("/api/auth/me");
    expect(curlExample(["ai:invoke"])).toContain("$HUB_API_KEY");
  });
});
