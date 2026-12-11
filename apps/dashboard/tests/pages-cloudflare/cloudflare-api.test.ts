import { afterEach, describe, expect, it } from "bun:test";

import { ApiClient } from "@/api";
import { cloudflareApi } from "@/cloudflare-api";
import { json, pathOf, stubFetch, type FetchStub } from "../logic/fetch-stub";

let stub: FetchStub | null = null;

afterEach(() => {
  stub?.restore();
  stub = null;
});

function client() {
  return cloudflareApi(new ApiClient("http://api.test", "hub_service_key", "acme"));
}

describe("cloudflareApi", () => {
  it("reads the setup status with the client's auth and tenant", async () => {
    stub = stubFetch(() => json({ connected: false }));
    const result = await client().cloudflareSetup();
    expect(result).toEqual({ connected: false } as never);
    const [call] = stub.calls;
    expect(call?.method).toBe("GET");
    expect(pathOf(call!)).toBe("/api/setup/cloudflare");
    expect(call?.headers.get("authorization")).toBe("Bearer hub_service_key");
    expect(call?.headers.get("x-tenant-id")).toBe("acme");
  });

  it("sends each action to its path with the exact body", async () => {
    stub = stubFetch(() => json({ accounts: [], zones: [] }));
    const api = client();
    await api.connectCloudflare("cf-token");
    await api.setCloudflareTarget({ accountId: "a", zoneId: "z", hostname: "hub.example.com" });
    await api.createCloudflareTunnel();
    await api.createCloudflareDns({ ip: "203.0.113.10", proxied: false });
    await api.createCloudflareTurnstile();
    await api.disconnectCloudflare();
    expect(stub.calls.map((call) => [call.method, pathOf(call), call.body ? JSON.parse(call.body) : null])).toEqual([
      ["POST", "/api/setup/cloudflare/token", { apiToken: "cf-token" }],
      ["POST", "/api/setup/cloudflare/target", { accountId: "a", zoneId: "z", hostname: "hub.example.com" }],
      ["POST", "/api/setup/cloudflare/tunnel", null],
      ["POST", "/api/setup/cloudflare/dns", { ip: "203.0.113.10", proxied: false }],
      ["POST", "/api/setup/cloudflare/turnstile", null],
      ["DELETE", "/api/setup/cloudflare/token", null],
    ]);
  });

  it("resolves an empty response to null", async () => {
    stub = stubFetch(() => new Response(null, { status: 204 }));
    expect(await client().disconnectCloudflare()).toBeNull();
  });

  it("turns an API error into its message", async () => {
    stub = stubFetch(() => json({ message: "Cloudflare: Invalid API Token" }, { status: 502 }));
    await expect(client().connectCloudflare("bad")).rejects.toThrow("Cloudflare: Invalid API Token");
  });
});
