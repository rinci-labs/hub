import { describe, expect, it } from "bun:test";
import { AuthModel } from "../src/modules/auth/schema";

describe("auth scope schemas", () => {
  it("rejects unknown register API key scopes", () => {
    expect(AuthModel.registerBody.safeParse({
      email: "new@rin.ci",
      scopes: ["user", "unknown:scope"],
    }).success).toBe(false);
  });

  it("rejects unknown created API key scopes", () => {
    expect(AuthModel.createApiKeyBody.safeParse({
      name: "Email key",
      scopes: ["emails:send", "unknown:scope"],
    }).success).toBe(false);
  });
});
