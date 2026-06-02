import { describe, expect, it } from "bun:test";

import { getRedisConnectionOptions } from "../src/libs/redis";

describe("Redis configuration", () => {
  it("builds direct Redis connection options", () => {
    expect(getRedisConnectionOptions({ commandTimeout: 1234, connectTimeout: 5678 })).toMatchObject({
      url: "redis://localhost:6379",
      commandTimeout: 1234,
      connectTimeout: 5678,
      lazyConnect: true,
      enableReadyCheck: false,
      maxRetriesPerRequest: 1,
    });
  });
});
