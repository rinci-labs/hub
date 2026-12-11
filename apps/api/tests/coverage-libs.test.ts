import "./support/eden-env";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";

import { getContext, newRequestId, requestIdFor, runWithContext, setContext } from "../src/libs/context";
import { AppError, createErrorResponse, ErrorCode, ErrorModel, ErrorResponses } from "../src/libs/errors";
import { logger } from "../src/libs/logger";
import {
  assertProviderDestination,
  assertPublicHost,
  assertPublicUrl,
  BlockedDestinationError,
  isPrivateAddress,
  useOutboundResolverForTests,
} from "../src/libs/outbound";
import { RateLimiter } from "../src/libs/rate-limit";
import { type RedisLike, useRedisClientForTests } from "../src/libs/redis";
import { getSecretBox, SecretBox, SecretBoxError } from "../src/libs/secrets";

const originalWarn = logger.warn;
beforeAll(() => {
  logger.warn = (() => {}) as typeof logger.warn;
});
afterAll(() => {
  logger.warn = originalWarn;
});
afterEach(() => {
  useOutboundResolverForTests(null);
  useRedisClientForTests(undefined);
});

// ---------------------------------------------------------------- outbound

describe("isPrivateAddress (IPv4)", () => {
  const cases: Array<[string, boolean]> = [
    ["0.0.0.0", true],
    ["0.255.255.255", true],
    ["10.0.0.0", true],
    ["10.255.255.255", true],
    ["11.0.0.1", false],
    ["100.63.255.255", false],
    ["100.64.0.0", true],
    ["100.127.255.255", true],
    ["100.128.0.0", false],
    ["127.0.0.1", true],
    ["127.255.255.254", true],
    ["169.254.0.1", true],
    ["169.255.0.1", false],
    ["172.15.255.255", false],
    ["172.16.0.0", true],
    ["172.31.255.255", true],
    ["172.32.0.0", false],
    ["192.0.0.1", true],
    ["192.0.2.1", false],
    ["192.168.0.1", true],
    ["192.169.0.1", false],
    ["198.17.255.255", false],
    ["198.18.0.0", true],
    ["198.19.255.255", true],
    ["198.20.0.0", false],
    ["223.255.255.255", false],
    ["224.0.0.1", true],
    ["239.255.255.255", true],
    ["240.0.0.1", true],
    ["255.255.255.255", true],
    ["8.8.8.8", false],
  ];
  for (const [ip, expected] of cases) {
    it(`${ip} -> ${expected ? "private" : "public"}`, () => {
      expect(isPrivateAddress(ip)).toBe(expected);
    });
  }
});

describe("isPrivateAddress (IPv6 and non-addresses)", () => {
  it("blocks unspecified, loopback, ULA, link-local and multicast", () => {
    for (const ip of ["::", "::1", "fc00::1", "fdff::1", "fe80::1", "fe9a::1", "feab::1", "febf::ffff", "ff02::1", "FE80::1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
  });

  it("checks IPv4-mapped addresses written in dotted form by their IPv4 part", () => {
    expect(isPrivateAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateAddress("::ffff:169.254.169.254")).toBe(true);
    expect(isPrivateAddress("::ffff:8.8.8.8")).toBe(false);
  });

  // Regression test (fixed): isPrivateAddress (src/libs/outbound.ts) only recognises IPv4-mapped IPv6
  // in dotted form (::ffff:a.b.c.d). The same addresses in hex form
  // (::ffff:7f00:1 = 127.0.0.1, ::ffff:a00:1 = 10.0.0.1, ::ffff:a9fe:a9fe =
  // 169.254.169.254) are classed as public. The WHATWG URL parser always
  // serialises "[::ffff:127.0.0.1]" to "[::ffff:7f00:1]", so assertPublicUrl
  // lets "http://[::ffff:127.0.0.1]/" (loopback) and "http://[::ffff:a9fe:a9fe]/"
  // (cloud metadata) through: an SSRF bypass for webhooks and tenant providers.
  it("checks IPv4-mapped addresses written in hex form", () => {
    expect(isPrivateAddress("::ffff:7f00:1")).toBe(true);
    expect(isPrivateAddress("::ffff:a00:1")).toBe(true);
    expect(isPrivateAddress("::ffff:a9fe:a9fe")).toBe(true);
  });

  it("blocks IPv4-mapped loopback and metadata URLs", async () => {
    await expect(assertPublicUrl("http://[::ffff:127.0.0.1]/")).rejects.toBeInstanceOf(BlockedDestinationError);
    await expect(assertPublicUrl("http://[::ffff:169.254.169.254]/latest")).rejects.toBeInstanceOf(BlockedDestinationError);
  });

  it("checks IPv4 addresses embedded in NAT64, 6to4 and IPv4-compatible IPv6", () => {
    expect(isPrivateAddress("64:ff9b::7f00:1")).toBe(true);
    expect(isPrivateAddress("64:ff9b::a9fe:a9fe")).toBe(true);
    expect(isPrivateAddress("64:ff9b::808:808")).toBe(false);
    expect(isPrivateAddress("2002:7f00:1::")).toBe(true);
    expect(isPrivateAddress("2002:c0a8:101::1")).toBe(true);
    expect(isPrivateAddress("2002:808:808::")).toBe(false);
    expect(isPrivateAddress("::7f00:1")).toBe(true);
    expect(isPrivateAddress("::127.0.0.1")).toBe(true);
    expect(isPrivateAddress("0:0:0:0:0:ffff:7f00:1")).toBe(true);
    expect(isPrivateAddress("fe80::1%eth0")).toBe(true);
    expect(isPrivateAddress("fec0::1")).toBe(true);
  });

  it("treats malformed IPv6 as private", () => {
    expect(isPrivateAddress("1::2::3")).toBe(true);
  });

  it("treats public IPv6 as public", () => {
    expect(isPrivateAddress("2001:4860:4860::8888")).toBe(false);
    expect(isPrivateAddress("2606:4700:4700::1111")).toBe(false);
  });

  it("treats anything that is not an IP address as private", () => {
    expect(isPrivateAddress("example.com")).toBe(true);
    expect(isPrivateAddress("")).toBe(true);
    expect(isPrivateAddress("999.1.1.1")).toBe(true);
  });
});

describe("assertPublicUrl", () => {
  it("blocks local names without resolving them", async () => {
    let lookups = 0;
    useOutboundResolverForTests(async () => {
      lookups += 1;
      return [{ address: "93.184.216.34" }];
    });
    for (const url of [
      "http://localhost/",
      "http://LOCALHOST:8080/x",
      "http://api.localhost/",
      "http://printer.local/",
      "http://metadata.google.internal/computeMetadata/v1/",
    ]) {
      await expect(assertPublicUrl(url)).rejects.toThrow("is not allowed");
    }
    expect(lookups).toBe(0);
  });

  it("checks literal IPs directly (v4, v6 and numeric forms the URL parser normalises)", async () => {
    let lookups = 0;
    useOutboundResolverForTests(async () => {
      lookups += 1;
      return [];
    });
    for (const url of ["http://127.0.0.1/", "http://[::1]/", "http://[fe80::1]/", "http://2130706433/", "http://0x7f.1/", "http://10.1/"]) {
      await expect(assertPublicUrl(url)).rejects.toThrow("resolves to a private address");
    }
    await expect(assertPublicUrl("http://[2606:4700:4700::1111]/")).resolves.toBeUndefined();
    await expect(assertPublicUrl("https://1.1.1.1/dns-query")).resolves.toBeUndefined();
    expect(lookups).toBe(0);
  });

  it("blocks a host when any resolved address is private, or none is returned", async () => {
    useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }, { address: "10.0.0.1" }]);
    await expect(assertPublicUrl("https://mixed.example.com/")).rejects.toBeInstanceOf(BlockedDestinationError);
    useOutboundResolverForTests(async () => [{ address: "2606:4700::1" }, { address: "fd12::1" }]);
    await expect(assertPublicUrl("https://mixed6.example.com/")).rejects.toBeInstanceOf(BlockedDestinationError);
    useOutboundResolverForTests(async () => []);
    await expect(assertPublicUrl("https://nothing.example.com/")).rejects.toThrow("private address");
  });

  it("passes the bare host name to the resolver", async () => {
    const hosts: string[] = [];
    useOutboundResolverForTests(async (host) => {
      hosts.push(host);
      return [{ address: "93.184.216.34" }];
    });
    await assertPublicUrl("https://user:pw@Hooks.Example.com:8443/path?q=1");
    expect(hosts).toEqual(["hooks.example.com"]);
  });

  it("propagates resolver failures and rejects malformed URLs", async () => {
    useOutboundResolverForTests(async () => {
      throw new Error("ENOTFOUND");
    });
    await expect(assertPublicUrl("https://missing.example.com/")).rejects.toThrow("ENOTFOUND");
    await expect(assertPublicUrl("not a url")).rejects.toThrow();
  });
});

describe("assertPublicHost and assertProviderDestination", () => {
  it("wraps bare IPv6 hosts in brackets", async () => {
    await expect(assertPublicHost("::1")).rejects.toBeInstanceOf(BlockedDestinationError);
    await expect(assertPublicHost("[::1]")).rejects.toBeInstanceOf(BlockedDestinationError);
    await expect(assertPublicHost("2606:4700:4700::1111")).resolves.toBeUndefined();
    await expect(assertPublicHost("127.0.0.1")).rejects.toBeInstanceOf(BlockedDestinationError);
  });

  it("checks both host and endpoint and skips the default tenant", async () => {
    useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }]);
    await expect(
      assertProviderDestination("tenant-1", "default", { host: "smtp.example.com", endpoint: "http://127.0.0.1/" }),
    ).rejects.toBeInstanceOf(BlockedDestinationError);
    await expect(assertProviderDestination("tenant-1", "default", {})).resolves.toBeUndefined();
    await expect(
      assertProviderDestination("default", "default", { host: "localhost", endpoint: "http://10.0.0.1/" }),
    ).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------- secrets

describe("SecretBox", () => {
  const box = new SecretBox("k".repeat(32));

  it("round-trips with and without associated data, including empty and unicode text", () => {
    for (const text of ["", "pässwörd 🔑", "x".repeat(10_000)]) {
      expect(box.decrypt(box.encrypt(text, "aad"), "aad")).toBe(text);
      expect(box.decrypt(box.encrypt(text))).toBe(text);
    }
  });

  it("uses a fresh IV for every encryption", () => {
    const a = box.encrypt("same", "aad");
    const b = box.encrypt("same", "aad");
    expect(a).not.toBe(b);
    expect(a.split(".")).toHaveLength(4);
  });

  it("fails with the wrong or missing associated data", () => {
    const sealed = box.encrypt("secret", "tenant-1:p1");
    expect(() => box.decrypt(sealed, "tenant-1:p2")).toThrow(SecretBoxError);
    expect(() => box.decrypt(sealed)).toThrow("could not be decrypted");
    const unbound = box.encrypt("secret");
    expect(() => box.decrypt(unbound, "tenant-1:p1")).toThrow("could not be decrypted");
  });

  it("fails with a different key", () => {
    const other = new SecretBox("z".repeat(32));
    expect(() => other.decrypt(box.encrypt("secret", "aad"), "aad")).toThrow("could not be decrypted");
  });

  it("detects tampering with the ciphertext, tag or IV", () => {
    const sealed = box.encrypt("secret value", "aad");
    const [version, iv, tag, ciphertext] = sealed.split(".") as [string, string, string, string];
    const flip = (part: string) => {
      const bytes = Buffer.from(part, "base64url");
      bytes[0] = bytes[0]! ^ 0x01;
      return bytes.toString("base64url");
    };
    for (const tampered of [
      [version, iv, tag, flip(ciphertext)],
      [version, iv, flip(tag), ciphertext],
      [version, flip(iv), tag, ciphertext],
    ]) {
      expect(() => box.decrypt(tampered.join("."), "aad")).toThrow("could not be decrypted");
    }
  });

  it("rejects unknown versions and malformed payloads", () => {
    const sealed = box.encrypt("secret");
    expect(() => box.decrypt(sealed.replace(/^v1\./, "v2."))).toThrow("Unsupported secret format");
    expect(() => box.decrypt("v1.onlytwo")).toThrow("Unsupported secret format");
    expect(() => box.decrypt("garbage")).toThrow("Unsupported secret format");
    expect(() => box.decrypt("")).toThrow(SecretBoxError);
  });

  it("requires a key of at least 32 characters", () => {
    expect(() => new SecretBox("k".repeat(31))).toThrow("at least 32 characters");
    expect(() => new SecretBox("")).toThrow(SecretBoxError);
    expect(() => new SecretBox("k".repeat(32))).not.toThrow();
  });

  it("getSecretBox returns null without a key and caches per key", () => {
    expect(getSecretBox(undefined)).toBeNull();
    expect(getSecretBox("")).toBeNull();
    const a = getSecretBox("a".repeat(40));
    expect(getSecretBox("a".repeat(40))).toBe(a);
    const b = getSecretBox("b".repeat(40));
    expect(b).not.toBe(a);
    expect(() => getSecretBox("short")).toThrow(SecretBoxError);
  });
});

// ---------------------------------------------------------------- rate limiter

function fakeRedis(overrides: Partial<RedisLike> = {}) {
  const values = new Map<string, number>();
  const ttls = new Map<string, number>();
  const calls: string[] = [];
  const client: RedisLike = {
    ping: async () => "PONG",
    get: async (key) => (values.has(key) ? String(values.get(key)) : null),
    incr: async (key) => {
      calls.push(`incr:${key}`);
      values.set(key, (values.get(key) ?? 0) + 1);
      return values.get(key)!;
    },
    incrby: async (key, amount) => {
      calls.push(`incrby:${key}:${amount}`);
      values.set(key, (values.get(key) ?? 0) + amount);
      return values.get(key)!;
    },
    pttl: async (key) => (ttls.has(key) ? ttls.get(key)! : values.has(key) ? -1 : -2),
    pexpire: async (key, ttl) => {
      calls.push(`pexpire:${key}:${ttl}`);
      ttls.set(key, ttl);
      return 1;
    },
    set: async () => "OK",
    ...overrides,
  };
  return { client, values, ttls, calls };
}

describe("RateLimiter", () => {
  it("falls back to memory when Redis is not configured", async () => {
    useRedisClientForTests(null);
    const limiter = new RateLimiter({ keyPrefix: `mem-${crypto.randomUUID()}`, limit: 2, windowMs: 60_000 });
    const first = await limiter.increment("k");
    expect(first).toMatchObject({ count: 1, limit: 2, remaining: 1, exceeded: false });
    await limiter.increment("k");
    const third = await limiter.increment("k");
    expect(third).toMatchObject({ count: 3, remaining: 0, exceeded: true });
    expect(third.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(third.retryAfterSec).toBeLessThanOrEqual(60);
    // Other keys have their own counters.
    expect((await limiter.increment("other")).count).toBe(1);
  });

  it("starts a new memory window after the old one ends", async () => {
    useRedisClientForTests(null);
    const limiter = new RateLimiter({ keyPrefix: `win-${crypto.randomUUID()}`, limit: 1, windowMs: 20 });
    await limiter.increment("k");
    expect((await limiter.increment("k")).exceeded).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await limiter.increment("k")).toMatchObject({ count: 1, exceeded: false });
    expect((await limiter.peek("k")).count).toBe(1);
  });

  it("uses a per-call limit override", async () => {
    useRedisClientForTests(null);
    const limiter = new RateLimiter({ keyPrefix: `ovr-${crypto.randomUUID()}`, limit: 100, windowMs: 60_000 });
    expect((await limiter.increment("k", 1)).exceeded).toBe(false);
    expect((await limiter.increment("k", 1)).exceeded).toBe(true);
  });

  it("floors fractional amounts and never counts negative amounts", async () => {
    useRedisClientForTests(null);
    const limiter = new RateLimiter({ keyPrefix: `amt-${crypto.randomUUID()}`, limit: 100, windowMs: 60_000 });
    expect((await limiter.incrementBy("k", 2.9)).count).toBe(2);
    expect((await limiter.incrementBy("k", -10)).count).toBe(2);
  });

  it("peek reports exceeded once the budget is used up, increment only once it is passed", async () => {
    useRedisClientForTests(null);
    const limiter = new RateLimiter({ keyPrefix: `peek-${crypto.randomUUID()}`, limit: 2, windowMs: 60_000 });
    await limiter.increment("k");
    const atLimit = await limiter.increment("k");
    expect(atLimit.exceeded).toBe(false);
    expect((await limiter.peek("k")).exceeded).toBe(true);
    expect((await limiter.peek("k")).count).toBe(2);
  });

  it("counts in Redis and sets the window expiry on the first hit", async () => {
    const redis = fakeRedis();
    useRedisClientForTests(redis.client);
    const limiter = new RateLimiter({ keyPrefix: "redis-test", limit: 5, windowMs: 30_000 });
    const first = await limiter.increment("k");
    expect(first.count).toBe(1);
    await limiter.incrementBy("k", 3);
    expect(redis.calls).toEqual(["incr:redis-test:k", "pexpire:redis-test:k:30000", "incrby:redis-test:k:3"]);
    const peek = await limiter.peek("k");
    expect(peek.count).toBe(4);
    expect(peek.resetAt - Date.now()).toBeLessThanOrEqual(30_000);
  });

  it("falls back to memory when a Redis command fails", async () => {
    const redis = fakeRedis({
      incr: async () => {
        throw new Error("connection lost");
      },
      get: async () => {
        throw new Error("connection lost");
      },
    });
    useRedisClientForTests(redis.client);
    const limiter = new RateLimiter({ keyPrefix: `fail-${crypto.randomUUID()}`, limit: 1, windowMs: 60_000 });
    expect((await limiter.increment("k")).count).toBe(1);
    expect((await limiter.increment("k")).exceeded).toBe(true);
    expect((await limiter.peek("k")).count).toBe(2);
  });
});

// ---------------------------------------------------------------- errors

describe("error responses", () => {
  it("shapes AppErrors with code, message, path and request id", () => {
    const request = new Request("https://hub.test/api/things/1?token=secret", { headers: { "x-request-id": "req-1" } });
    const body = createErrorResponse(ErrorResponses.notFound("Thing"), request);
    expect(body).toMatchObject({
      error: "NOT_FOUND",
      code: "NOT_FOUND",
      message: "Thing not found",
      path: "/api/things/1",
      requestId: "req-1",
    });
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
    expect(ErrorModel.notFound.safeParse(body).success).toBe(true);
  });

  it("hides internal error details", () => {
    const body = createErrorResponse(new Error("password=hunter2 at db.ts:12"), "/api/x");
    expect(body).toMatchObject({ code: "INTERNAL_ERROR", message: "Internal server error", path: "/api/x" });
    expect(JSON.stringify(body)).not.toContain("hunter2");
    expect(createErrorResponse("a string").message).toBe("Internal server error");
    expect(ErrorModel.internal.safeParse(body).success).toBe(true);
  });

  it("drops query strings from paths and tolerates a missing path", () => {
    expect(createErrorResponse(ErrorResponses.forbidden(), "/api/x?key=abc").path).toBe("/api/x");
    expect(createErrorResponse(ErrorResponses.forbidden()).path).toBeUndefined();
  });

  it("takes the request id from the active context when given a path", () => {
    const body = runWithContext({ requestId: "ctx-7" }, () => createErrorResponse(ErrorResponses.conflict(), "/x"));
    expect(body.requestId).toBe("ctx-7");
    expect("requestId" in createErrorResponse(ErrorResponses.conflict(), "/x")).toBe(false);
  });

  it("maps every helper to its status, code and default message", () => {
    const cases: Array<[AppError, number, ErrorCode, string]> = [
      [ErrorResponses.unauthorized(), 401, ErrorCode.UNAUTHORIZED, "Missing or invalid authentication token"],
      [ErrorResponses.conflict(), 409, ErrorCode.CONFLICT, "Resource already exists"],
      [ErrorResponses.tooManyRequests(), 429, ErrorCode.VALIDATION_ERROR, "Too many requests"],
      [ErrorResponses.forbidden(), 403, ErrorCode.FORBIDDEN, "Access denied"],
      [ErrorResponses.notFound(), 404, ErrorCode.NOT_FOUND, "Resource not found"],
      [ErrorResponses.validationError(), 400, ErrorCode.VALIDATION_ERROR, "Validation failed"],
      [ErrorResponses.queueError(), 500, ErrorCode.QUEUE_ERROR, "Queue operation failed"],
      [ErrorResponses.smtpError(), 500, ErrorCode.SMTP_ERROR, "SMTP service error"],
      [ErrorResponses.serviceUnavailable(), 503, ErrorCode.SERVICE_UNAVAILABLE, "Service is unavailable"],
      [ErrorResponses.internalError(), 500, ErrorCode.INTERNAL_ERROR, "Internal server error"],
    ];
    for (const [error, status, code, message] of cases) {
      expect(error).toBeInstanceOf(AppError);
      expect(error.name).toBe("AppError");
      expect([error.statusCode, error.code, error.message]).toEqual([status, code, message]);
    }
    expect(ErrorResponses.tooManyRequests("slow").message).toBe("slow");
    expect(ErrorResponses.serviceUnavailable("Redis").message).toBe("Redis is unavailable");
  });
});

describe("request context", () => {
  it("setContext adds fields inside a context, ignores nullish values and is a no-op outside", () => {
    runWithContext({ requestId: "r1" }, () => {
      setContext({ tenantId: "t1", userId: undefined });
      setContext({ userId: null as unknown as string });
      expect(getContext()).toEqual({ requestId: "r1", tenantId: "t1" });
    });
    setContext({ tenantId: "outside" });
    expect(getContext()).toBeUndefined();
  });

  it("does not let a context leak into its caller", () => {
    const context = { requestId: "r2" };
    runWithContext(context, () => setContext({ tenantId: "t2" }));
    expect(context).toEqual({ requestId: "r2" });
  });

  it("requestIdFor prefers the active context id", () => {
    const request = new Request("https://hub.test", { headers: { "x-request-id": "header-id" } });
    expect(runWithContext({ requestId: "ctx-id" }, () => requestIdFor(request))).toBe("ctx-id");
    expect(requestIdFor(request)).toBe("header-id");
    expect(newRequestId()).toMatch(/^[0-9a-f-]{36}$/);
  });
});
