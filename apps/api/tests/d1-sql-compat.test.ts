import { describe, expect, it } from "bun:test";

describe("D1 SQL compatibility", () => {
  it("does not use PostgreSQL cast syntax in dashboard analytics", async () => {
    const apiRoot = new URL("../", import.meta.url);
    const source = await Bun.file(new URL("src/modules/auth/repository.ts", apiRoot)).text();

    expect(source).not.toContain("::text");
  });
});
