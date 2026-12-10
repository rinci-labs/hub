import { describe, expect, it } from "bun:test";

import { findPreset, resolveServiceConfig } from "../src/modules/services/catalog";
import {
  buildTargetUrl,
  buildUpstreamRequest,
  Cooldowns,
  cooldownMs,
  filterResponseHeaders,
  InvalidServicePathError,
  orderAccounts,
  shouldFailOver,
} from "../src/modules/services/proxy";
import { ServiceModel } from "../src/modules/services/schema";

describe("service catalog", () => {
  it("fills in a preset's base URL and auth", () => {
    expect(resolveServiceConfig("firecrawl", {})).toEqual({
      baseUrl: "https://api.firecrawl.dev",
      authType: "bearer",
      authName: "authorization",
    });
    expect(resolveServiceConfig("exa", {})?.authName).toBe("x-api-key");
  });

  it("lets an account override the preset", () => {
    const resolved = resolveServiceConfig("firecrawl", { baseUrl: "https://fc.example.com/v1", authType: "query" });
    expect(resolved).toEqual({ baseUrl: "https://fc.example.com/v1", authType: "query", authName: "api_key" });
  });

  it("needs a base URL for a service without a preset", () => {
    expect(findPreset("acme")).toBeUndefined();
    expect(resolveServiceConfig("acme", {})).toBeNull();
    expect(resolveServiceConfig("acme", { baseUrl: "https://api.acme.dev" })?.authType).toBe("bearer");
  });

  it("refuses reserved and malformed service slugs", () => {
    const base = { name: "main", secret: "k" };
    expect(ServiceModel.createAccountBody.safeParse({ ...base, service: "accounts" }).success).toBe(false);
    expect(ServiceModel.createAccountBody.safeParse({ ...base, service: "Fire Crawl" }).success).toBe(false);
    expect(ServiceModel.createAccountBody.safeParse({ ...base, service: "firecrawl" }).success).toBe(true);
  });
});

describe("buildTargetUrl", () => {
  it("joins the path under the base URL and keeps the query", () => {
    expect(buildTargetUrl("https://api.firecrawl.dev", "/v1/scrape", "?a=1").toString()).toBe(
      "https://api.firecrawl.dev/v1/scrape?a=1",
    );
    expect(buildTargetUrl("https://host.dev/api/", "v2/x", "").toString()).toBe("https://host.dev/api/v2/x");
  });

  it("refuses paths that climb out of the base", () => {
    expect(() => buildTargetUrl("https://host.dev/api", "../admin", "")).toThrow(InvalidServicePathError);
    expect(() => buildTargetUrl("https://host.dev/api", "a/%2e%2e/%2e%2e/admin", "")).toThrow(InvalidServicePathError);
    expect(() => buildTargetUrl("https://host.dev/api", "a/..%5Cb", "")).toThrow(InvalidServicePathError);
  });

  it("never lets the path pick another host", () => {
    const target = buildTargetUrl("https://host.dev", "//evil.example/x", "");
    expect(target.host).toBe("host.dev");
    expect(() => buildTargetUrl("https://host.dev", "%ZZ", "")).toThrow(InvalidServicePathError);
  });
});

describe("buildUpstreamRequest", () => {
  const incoming = new Headers({
    authorization: "Bearer hub-key",
    cookie: "session=1",
    "x-tenant-id": "t1",
    "x-forwarded-for": "10.0.0.1",
    "content-type": "application/json",
    "x-custom": "kept",
  });
  const target = new URL("https://api.example.com/v1/x?q=1");

  it("swaps the caller's credentials for the account's bearer key", () => {
    const { headers, url } = buildUpstreamRequest(incoming, target, { baseUrl: "", authType: "bearer", authName: "authorization" }, "sk-1");
    expect(headers.get("authorization")).toBe("Bearer sk-1");
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("x-tenant-id")).toBeNull();
    expect(headers.get("x-forwarded-for")).toBeNull();
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-custom")).toBe("kept");
    expect(url).toBe("https://api.example.com/v1/x?q=1");
  });

  it("sends the key in a named header, ignoring a caller-supplied one", () => {
    const withHeader = new Headers({ "x-subscription-token": "caller-value" });
    const { headers } = buildUpstreamRequest(withHeader, target, { baseUrl: "", authType: "header", authName: "X-Subscription-Token" }, "sk-2");
    expect(headers.get("x-subscription-token")).toBe("sk-2");
    expect(headers.get("authorization")).toBeNull();
  });

  it("sends the key as a query parameter or HTTP basic", () => {
    const query = buildUpstreamRequest(new Headers(), target, { baseUrl: "", authType: "query", authName: "api_key" }, "sk-3");
    expect(new URL(query.url).searchParams.get("api_key")).toBe("sk-3");
    expect(new URL(query.url).searchParams.get("q")).toBe("1");
    const basic = buildUpstreamRequest(new Headers(), target, { baseUrl: "", authType: "basic", authName: "authorization" }, "user:pass");
    expect(basic.headers.get("authorization")).toBe(`Basic ${btoa("user:pass")}`);
  });
});

describe("failover rules", () => {
  it("moves on when an account is turned away, for any method", () => {
    for (const status of [401, 402, 403, 429]) {
      expect(shouldFailOver("POST", status)).toBe(true);
      expect(shouldFailOver("GET", status)).toBe(true);
    }
  });

  it("retries server errors only for requests safe to repeat", () => {
    expect(shouldFailOver("GET", 503)).toBe(true);
    expect(shouldFailOver("POST", 503)).toBe(false);
    expect(shouldFailOver("POST", 400)).toBe(false);
    expect(shouldFailOver("GET", 404)).toBe(false);
  });

  it("rests an account for Retry-After, capped", () => {
    expect(cooldownMs(429, "7")).toBe(7000);
    expect(cooldownMs(429, "9999")).toBe(300_000);
    expect(cooldownMs(429, null)).toBe(30_000);
    const now = Date.parse("2026-12-10T10:00:00Z");
    expect(cooldownMs(429, "Thu, 10 Dec 2026 10:00:20 GMT", now)).toBe(20_000);
    expect(cooldownMs(401, null)).toBe(300_000);
    expect(cooldownMs(500, null)).toBe(0);
  });

  it("forgets a cooldown once it ends", () => {
    const cooldowns = new Cooldowns();
    cooldowns.rest("a", 1000, 0);
    expect(cooldowns.isResting("a", 500)).toBe(true);
    expect(cooldowns.isResting("a", 1000)).toBe(false);
    cooldowns.rest("b", 1000, 0);
    cooldowns.clear("b");
    expect(cooldowns.isResting("b", 1)).toBe(false);
  });
});

describe("orderAccounts", () => {
  const accounts = [
    { id: "a", name: "a", priority: 0 },
    { id: "b", name: "b", priority: 0 },
    { id: "c", name: "c", priority: 5 },
  ];
  const none = () => false;

  it("tries lower priority first and rotates accounts that share one", () => {
    expect(orderAccounts(accounts, 0, none).map((a) => a.id)).toEqual(["a", "b", "c"]);
    expect(orderAccounts(accounts, 1, none).map((a) => a.id)).toEqual(["b", "a", "c"]);
    expect(orderAccounts(accounts, 2, none).map((a) => a.id)).toEqual(["a", "b", "c"]);
  });

  it("puts resting accounts last instead of dropping them", () => {
    expect(orderAccounts(accounts, 0, (id) => id === "a").map((a) => a.id)).toEqual(["b", "c", "a"]);
    expect(orderAccounts(accounts, 0, () => true).map((a) => a.id)).toEqual(["a", "b", "c"]);
  });
});

describe("filterResponseHeaders", () => {
  it("drops cookies and transport headers from the service's answer", () => {
    const headers = filterResponseHeaders(
      new Headers({ "set-cookie": "x=1", "content-encoding": "gzip", "content-type": "application/json", "x-ratelimit-remaining": "9" }),
    );
    expect(headers.get("set-cookie")).toBeNull();
    expect(headers.get("content-encoding")).toBeNull();
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-ratelimit-remaining")).toBe("9");
  });
});
