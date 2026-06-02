import { describe, expect, it } from "bun:test";

import { resetEnvForTests } from "../src/config/env";
import { getRedisConnectionOptions } from "../src/libs/redis";

describe("Redis configuration", () => {
  it("builds direct Redis connection options", () => {
    process.env.SERVICE_KEY = "test-service-key-with-enough-length";
    process.env.REDIS_URL = "redis://localhost:6379";
    resetEnvForTests();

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
