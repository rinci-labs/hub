import { describe, expect, it } from "bun:test";

import { buildCloudflaredAccessTcpArgs } from "../src/libs/redis";

describe("Redis configuration", () => {
  it("does not configure Cloudflare KV as the Redis store", async () => {
    const apiRoot = new URL("../", import.meta.url);
    const wrangler = await Bun.file(new URL("wrangler.jsonc", apiRoot)).text();
    const redisSource = await Bun.file(new URL("src/libs/redis.ts", apiRoot)).text();

    expect(wrangler).not.toContain("kv_namespaces");
    expect(redisSource).not.toContain("KVRedisClient");
    expect(redisSource).not.toContain("KVNamespace");
  });

  it("builds a Cloudflare Access TCP proxy command for Redis", () => {
    expect(
      buildCloudflaredAccessTcpArgs({
        hostname: "dragonfly-mail.rin.ci",
        localHost: "127.0.0.1",
        localPort: 16379,
      }),
    ).toEqual([
      "access",
      "tcp",
      "--hostname",
      "dragonfly-mail.rin.ci",
      "--url",
      "127.0.0.1:16379",
    ]);
  });
});
