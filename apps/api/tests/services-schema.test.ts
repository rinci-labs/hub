import { describe, expect, it } from "bun:test";

import { SERVICE_PRESETS } from "../src/modules/services/catalog";
import { SERVICE_SLUG_PATTERN, ServiceModel } from "../src/modules/services/schema";

/** Request and response schemas of the service gateway. Pure parsing, no stubs. */

const create = (input: Record<string, unknown>) =>
  ServiceModel.createAccountBody.safeParse({ service: "acme", name: "main", secret: "sk", ...input });
const update = (input: Record<string, unknown>) => ServiceModel.updateAccountBody.safeParse(input);

describe("service slugs", () => {
  it("accepts lowercase letters, digits and dashes up to 40 characters", () => {
    for (const service of ["a", "1api", "my-api", "x-1-2", "a".repeat(40), "acme-"]) {
      expect(create({ service }).success).toBe(true);
    }
  });

  it("refuses reserved, uppercase, empty, too long and malformed slugs", () => {
    for (const service of ["accounts", "catalog", "Acme", "ACME", "", "a".repeat(41), "-acme", "my_api", "my.api", "a b", "a/b"]) {
      expect(create({ service }).success).toBe(false);
    }
  });

  it("says why a reserved slug is refused", () => {
    const result = create({ service: "catalog" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain("This name is reserved");
  });

  it("matches the proxy's own slug check, so every account can be reached", () => {
    for (const service of ["a", "1api", "my-api", "a".repeat(40), "a".repeat(41), "Acme", "-x", "", "my_api"]) {
      const accepted = create({ service }).success;
      expect(SERVICE_SLUG_PATTERN.test(service)).toBe(accepted);
    }
  });

  it("gives every preset a valid slug", () => {
    for (const preset of SERVICE_PRESETS) expect(create({ service: preset.id }).success).toBe(true);
  });
});

describe("account names", () => {
  it("accepts letters, digits, spaces, dots, dashes and underscores", () => {
    for (const name of ["main", "Main key", "team_2.backup-1", "1", "A".repeat(60)]) {
      expect(create({ name }).success).toBe(true);
    }
  });

  it("refuses empty, too long and odd names", () => {
    for (const name of ["", " main", ".main", "-main", "_main", "A".repeat(61), "main/key", "main@x", "naïve", "a\nb"]) {
      expect(create({ name }).success).toBe(false);
    }
  });

  it("applies the same rules on update", () => {
    expect(update({ name: "renamed key" }).success).toBe(true);
    expect(update({ name: " renamed" }).success).toBe(false);
    expect(update({ name: "" }).success).toBe(false);
  });
});

describe("priority, enabled and secret", () => {
  it("defaults priority to 0, enabled to true and config to {}", () => {
    const result = ServiceModel.createAccountBody.parse({ service: "acme", name: "main", secret: "sk" });
    expect(result).toEqual({ service: "acme", name: "main", secret: "sk", priority: 0, enabled: true, config: {} });
  });

  it("keeps priority an integer from 0 to 1000", () => {
    for (const priority of [0, 1, 1000]) {
      expect(create({ priority }).success).toBe(true);
      expect(update({ priority }).success).toBe(true);
    }
    for (const priority of [-1, 1001, 1.5, "1", null]) {
      expect(create({ priority }).success).toBe(false);
      expect(update({ priority }).success).toBe(false);
    }
  });

  it("needs a key of 1 to 4096 characters on create; update may leave it out", () => {
    expect(ServiceModel.createAccountBody.safeParse({ service: "acme", name: "main" }).success).toBe(false);
    expect(create({ secret: "" }).success).toBe(false);
    expect(create({ secret: "k".repeat(4096) }).success).toBe(true);
    expect(create({ secret: "k".repeat(4097) }).success).toBe(false);
    expect(update({}).success).toBe(true);
    expect(update({ secret: "" }).success).toBe(false);
    expect(update({ secret: "k".repeat(4097) }).success).toBe(false);
  });

  it("only takes a boolean for enabled", () => {
    expect(update({ enabled: false }).success).toBe(true);
    expect(update({ enabled: "false" }).success).toBe(false);
  });
});

describe("account config", () => {
  it("accepts a base URL, auth type and auth name", () => {
    const config = { baseUrl: "https://api.acme.dev/v1", authType: "header", authName: "X-Api_Key-2" };
    expect(create({ config }).success).toBe(true);
    for (const authType of ["bearer", "header", "query", "basic"]) {
      expect(update({ config: { authType } }).success).toBe(true);
    }
  });

  it("is strict: unknown keys are refused, not dropped", () => {
    expect(create({ config: { baseUrl: "https://api.acme.dev", secret: "sk" } }).success).toBe(false);
    expect(update({ config: { headers: { "x-extra": "1" } } }).success).toBe(false);
  });

  it("refuses a malformed or overlong base URL", () => {
    expect(create({ config: { baseUrl: "api.acme.dev" } }).success).toBe(false);
    expect(create({ config: { baseUrl: "" } }).success).toBe(false);
    expect(create({ config: { baseUrl: `https://acme.dev/${"a".repeat(2048)}` } }).success).toBe(false);
  });

  it("refuses unknown auth types and odd auth names", () => {
    expect(create({ config: { authType: "oauth" } }).success).toBe(false);
    for (const authName of ["", "x api key", "x:key", "a".repeat(101)]) {
      expect(create({ config: { authName } }).success).toBe(false);
    }
    expect(create({ config: { authName: "a".repeat(100) } }).success).toBe(true);
  });
});

describe("other schemas", () => {
  it("needs a UUID account id in the path", () => {
    expect(ServiceModel.idParams.safeParse({ id: crypto.randomUUID() }).success).toBe(true);
    expect(ServiceModel.idParams.safeParse({ id: "not-a-uuid" }).success).toBe(false);
  });

  it("only ever reports deleted: true", () => {
    expect(ServiceModel.deletedResponse.safeParse({ deleted: true }).success).toBe(true);
    expect(ServiceModel.deletedResponse.safeParse({ deleted: false }).success).toBe(false);
  });

  it("has no field for the key in an account response", () => {
    expect(Object.keys(ServiceModel.account.shape)).not.toContain("secret");
    expect(Object.keys(ServiceModel.account.shape)).not.toContain("secretCiphertext");
    expect(Object.keys(ServiceModel.account.shape)).toContain("hasSecret");
  });

  it("describes the presets in the catalog response", () => {
    expect(ServiceModel.catalogResponse.safeParse({ services: SERVICE_PRESETS }).success).toBe(true);
  });
});
