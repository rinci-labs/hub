import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { defaultKeyHasher } from "@better-auth/api-key";

import { AUTH_BASE_PATH, isIdentityRoute } from "../src/libs/auth";

describe("identity route allowlist", () => {
  const route = (path: string) => `${AUTH_BASE_PATH}/${path}`;

  it("exposes sign-in, social callbacks, sessions and accepting invitations", () => {
    for (const path of [
      "sign-in/email",
      "sign-in/social",
      "callback/google",
      "callback/github",
      "get-session",
      "sign-up/email",
      "sign-out",
      "verify-email",
      "reset-password",
      "organization/accept-invitation",
      "organization/reject-invitation",
    ]) {
      expect(isIdentityRoute(route(path))).toBe(true);
    }
  });

  it("keeps organization and api-key management server-side only", () => {
    for (const path of [
      "organization/create",
      "organization/update",
      "organization/update-member-role",
      "organization/remove-member",
      "organization/invite-member",
      "organization/cancel-invitation",
      "organization/set-active",
      "api-key/create",
      "api-key/list",
      "api-key/update",
      "api-key/delete",
      "admin/set-role",
    ]) {
      expect(isIdentityRoute(route(path))).toBe(false);
    }
  });

  it("does not match lookalike paths", () => {
    expect(isIdentityRoute("/api/identity")).toBe(false);
    expect(isIdentityRoute("/api/identity/")).toBe(false);
    expect(isIdentityRoute("/api/identityx/get-session")).toBe(false);
    expect(isIdentityRoute("/api/auth/get-session")).toBe(false);
    expect(isIdentityRoute(route("get-session/extra"))).toBe(false);
    expect(isIdentityRoute(route("sign-in/email/../../organization/create"))).toBe(false);
    expect(isIdentityRoute(route("callback/google/../../api-key/create"))).toBe(false);
  });
});

/**
 * JS twin of the SQL in drizzle/0005_better_auth.sql that converts stored
 * keys: rtrim(translate(encode(decode(key_hash, 'hex'), 'base64'), '+/', '-_'), '=').
 * Postgres' base64 encoder wraps lines at 76 characters; a SHA-256 digest
 * (44 characters) never reaches that.
 */
function legacyHexToBetterAuthHash(hex: string): string {
  const base64 = Buffer.from(hex, "hex").toString("base64");
  const wrapped = base64.match(/.{1,76}/g)?.join("\n") ?? "";
  const translated = wrapped.replace(/[+/]/g, (char) => (char === "+" ? "-" : "_"));
  return translated.replace(/=+$/, "");
}

describe("api key hash migration", () => {
  it("defaultKeyHasher is SHA-256 in unpadded base64url", async () => {
    const token = `hub_${"ab".repeat(32)}`;
    const expected = createHash("sha256").update(token).digest("base64url");
    expect(await defaultKeyHasher(token)).toBe(expected);
    expect(await defaultKeyHasher(token)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("converts legacy SHA-256 hex hashes to what Better Auth computes", async () => {
    const legacyTokens = [
      "hub_test_token_abcdefghijklmnopqrstuvwxyz123456",
      `hub_${"0f".repeat(32)}`,
      // Digests containing '+' and '/' in standard base64 exercise the translate().
      ...Array.from({ length: 50 }, (_, i) => `hub_legacy_${i}`),
    ];

    let sawPlusOrSlash = false;
    for (const token of legacyTokens) {
      const legacyHex = createHash("sha256").update(token).digest("hex");
      sawPlusOrSlash ||= /[+/]/.test(Buffer.from(legacyHex, "hex").toString("base64"));
      expect(legacyHexToBetterAuthHash(legacyHex)).toBe(await defaultKeyHasher(token));
    }
    expect(sawPlusOrSlash).toBe(true);
  });
});
