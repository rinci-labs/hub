import { describe, expect, it } from "bun:test";

describe("D1 SQL compatibility", () => {
  it("does not use PostgreSQL cast syntax in dashboard analytics", async () => {
    const source = await Bun.file("src/modules/auth/repository.ts").text();

    expect(source).not.toContain("::text");
  });
});
