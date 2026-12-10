import { afterEach, describe, expect, it } from "bun:test";

import { parseEnv } from "../src/config/env.shared";
import { DEFAULT_TENANT_ID } from "../src/db/schema";
import { runWithContext, sanitizeRequestId } from "../src/libs/context";
import { buildLoggerOptions } from "../src/libs/logger";
import { assertPublicUrl, isPrivateAddress, useOutboundResolverForTests } from "../src/libs/outbound";
import { SecretBox } from "../src/libs/secrets";
import { AuthRepository } from "../src/modules/auth/repository";
import type { AuthContext } from "../src/modules/auth/types";
import { assertTenantMaySend } from "../src/modules/email/service";
import { eventReminderJobId } from "../src/modules/tasks/service";
import {
  effectiveSettings,
  emailDomain,
  isDomainCovered,
  isValidDomain,
  requireTenantRole,
  slugify,
} from "../src/modules/tenants/policy";
import { TenantRepository } from "../src/modules/tenants/repository";
import { TenantService, useDnsResolverForTests } from "../src/modules/tenants/service";
import pino from "pino";

const tenantAuth = (role: "owner" | "admin" | "member", settings = {}): AuthContext => ({
  user: { id: "user-1", email: "a@acme.test", role: "user" },
  method: "session",
  provider: "better-auth",
  scopes: ["user", "emails:send"],
  tenant: { id: "tenant-1", slug: "acme", name: "Acme", role, settings },
});

afterEach(() => {
  useOutboundResolverForTests(null);
  useDnsResolverForTests(null);
});

describe("tenant policy", () => {
  it("extracts and matches sender domains including subdomains", () => {
    expect(emailDomain("Acme <Hello@Mail.Acme.test>")).toBe("mail.acme.test");
    expect(emailDomain("not-an-email")).toBeUndefined();
    expect(isDomainCovered("mail.acme.test", ["acme.test"])).toBe(true);
    expect(isDomainCovered("acme.test", ["acme.test"])).toBe(true);
    expect(isDomainCovered("evilacme.test", ["acme.test"])).toBe(false);
  });

  it("validates domains and slugs", () => {
    expect(isValidDomain("acme.test")).toBe(true);
    expect(isValidDomain("-bad.test")).toBe(false);
    expect(isValidDomain("localhost")).toBe(false);
    expect(slugify("  Acme Corp, Inc.  ")).toBe("acme-corp-inc");
  });

  it("keeps legacy behaviour for the default tenant and isolates new tenants", () => {
    expect(effectiveSettings(DEFAULT_TENANT_ID, {})).toMatchObject({
      allowPlatformProviders: true,
      enforceVerifiedDomains: false,
      allowAdhocSmtp: true,
    });
    expect(effectiveSettings("tenant-1", {})).toMatchObject({
      allowPlatformProviders: false,
      enforceVerifiedDomains: true,
      allowAdhocSmtp: false,
    });
  });

  it("enforces tenant roles", () => {
    expect(() => requireTenantRole(tenantAuth("member"), "admin")).toThrow("Tenant admin role required");
    expect(requireTenantRole(tenantAuth("owner"), "admin").id).toBe("tenant-1");
    expect(() =>
      requireTenantRole({ ...tenantAuth("member"), tenant: null }, "member"),
    ).toThrow("No tenant selected");
  });
});

describe("sending policy", () => {
  const originalDomains = TenantRepository.listVerifiedDomainNames;
  afterEach(() => {
    TenantRepository.listVerifiedDomainNames = originalDomains;
  });

  it("rejects unverified sender domains and ad-hoc SMTP for new tenants", async () => {
    TenantRepository.listVerifiedDomainNames = async () => ["acme.test"];

    await expect(
      assertTenantMaySend(tenantAuth("member"), { from: "ceo@evil.test" }),
    ).rejects.toThrow('Sender domain "evil.test" is not a verified domain');
    await expect(
      assertTenantMaySend(tenantAuth("member"), {
        from: "x@acme.test",
        smtp: { host: "h", port: 25, user: "u", pass: "p" },
      }),
    ).rejects.toThrow("Ad-hoc SMTP credentials are disabled");
    expect(
      await assertTenantMaySend(tenantAuth("member"), { from: "Acme <news@mail.acme.test>" }),
    ).toBe("tenant-1");
  });

  it("refuses to send without a tenant", async () => {
    await expect(
      assertTenantMaySend({ ...tenantAuth("member"), tenant: null }, {}),
    ).rejects.toThrow("No tenant selected for sending");
  });
});

describe("tenant service rules", () => {
  it("lets only platform admins change platform-level settings", async () => {
    await expect(
      TenantService.update(tenantAuth("owner"), { settings: { allowPlatformProviders: true } }),
    ).rejects.toThrow("Only platform admins may set: allowPlatformProviders");
    await expect(TenantService.update(tenantAuth("owner"), { status: "suspended" })).rejects.toThrow(
      "Platform admin access required",
    );
  });

  it("does not let API keys create tenants", async () => {
    await expect(
      TenantService.create({ ...tenantAuth("owner"), method: "api_key" }, { name: "Other" }),
    ).rejects.toThrow("API keys are bound to one tenant");
  });

  it("only sends or cancels invitations from a signed-in session", async () => {
    const apiKeyOwner: AuthContext = { ...tenantAuth("owner"), method: "api_key", provider: "internal" };
    const request = new Request("https://hub.test/api/tenants/current/invitations");

    await expect(
      TenantService.invite(apiKeyOwner, request, { email: "new@acme.test", role: "member" }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(TenantService.cancelInvitation(apiKeyOwner, request, "invite-1")).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(
      TenantService.invite({ ...apiKeyOwner, method: "service_key" }, request, { email: "new@acme.test", role: "member" }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("protects the last owner", async () => {
    const original = { ...TenantRepository };
    TenantRepository.getMembership = async () => "owner";
    TenantRepository.countOwners = async () => 1;
    try {
      await expect(TenantService.removeMember(tenantAuth("owner"), "user-2")).rejects.toThrow(
        "A tenant needs at least one owner",
      );
      await expect(TenantService.removeMember(tenantAuth("admin"), "user-2")).rejects.toThrow(
        "Only owners can grant the owner role",
      );
    } finally {
      TenantRepository.getMembership = original.getMembership;
      TenantRepository.countOwners = original.countOwners;
    }
  });

  it("verifies domains through the DNS TXT record", async () => {
    const original = { ...TenantRepository };
    const originalSafe = AuthRepository.safe;
    const originalLog = AuthRepository.recordLog;
    const domain = {
      id: "d1",
      tenantId: "tenant-1",
      domain: "acme.test",
      status: "pending" as const,
      verificationToken: "tok",
      verifiedAt: null,
      createdAt: new Date(),
    };
    TenantRepository.findDomain = async () => domain;
    TenantRepository.markDomainVerified = async () => ({ ...domain, status: "verified", verifiedAt: new Date() });
    AuthRepository.recordLog = async () => {};
    AuthRepository.safe = async (operation, fallback) => {
      try {
        return await operation;
      } catch {
        return fallback;
      }
    };

    try {
      useDnsResolverForTests(async () => [["unrelated"]]);
      await expect(TenantService.verifyDomain(tenantAuth("admin"), "d1")).rejects.toThrow(
        "TXT record _rinci-hub.acme.test",
      );

      const lookups: string[] = [];
      useDnsResolverForTests(async (name) => {
        lookups.push(name);
        return [["rinci-hub-verify=", "tok"]];
      });
      const verified = await TenantService.verifyDomain(tenantAuth("admin"), "d1");
      expect(verified.status).toBe("verified");
      expect(lookups).toEqual(["_rinci-hub.acme.test"]);
    } finally {
      TenantRepository.findDomain = original.findDomain;
      TenantRepository.markDomainVerified = original.markDomainVerified;
      AuthRepository.safe = originalSafe;
      AuthRepository.recordLog = originalLog;
    }
  });
});

describe("secret box", () => {
  const box = new SecretBox("a-very-long-test-secret-key-with-32-plus-chars");

  it("round-trips and binds ciphertext to its associated data", () => {
    const sealed = box.encrypt("smtp-password", "tenant-1:p1");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain("smtp-password");
    expect(box.decrypt(sealed, "tenant-1:p1")).toBe("smtp-password");
    expect(() => box.decrypt(sealed, "tenant-2:p1")).toThrow("could not be decrypted");
  });

  it("rejects short keys", () => {
    expect(() => new SecretBox("short")).toThrow("at least 32 characters");
  });
});

describe("outbound SSRF guard", () => {
  it("classifies private addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111"]) {
      expect(isPrivateAddress(ip)).toBe(false);
    }
  });

  it("blocks hosts that resolve to private addresses", async () => {
    useOutboundResolverForTests(async () => [{ address: "10.0.0.5" }]);
    await expect(assertPublicUrl("https://internal.example.com/hook")).rejects.toThrow("private address");
    await expect(assertPublicUrl("http://postgres.mail.svc.cluster.local:5432")).rejects.toThrow();
    await expect(assertPublicUrl("http://localhost/x")).rejects.toThrow("not allowed");

    useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }]);
    await expect(assertPublicUrl("https://example.com/hook")).resolves.toBeUndefined();
  });
});

describe("tenant-scoped task ids", () => {
  it("never lets two tenants share an event reminder job id", () => {
    const at = "2026-06-01T00:00:00.000Z";
    expect(eventReminderJobId("t1", "k", at)).not.toBe(eventReminderJobId("t2", "k", at));
    expect(eventReminderJobId("t1", "a:b", at)).not.toContain(":");
  });
});

describe("structured logging", () => {
  function capture() {
    const lines: Array<Record<string, unknown>> = [];
    const options = buildLoggerOptions();
    delete options.transport;
    const log = pino({ ...options, level: "debug" }, {
      write: (line: string) => lines.push(JSON.parse(line)),
    });
    return { log, lines };
  }

  it("tags lines with the active request context", () => {
    const { log, lines } = capture();
    runWithContext({ requestId: "req-9", tenantId: "tenant-1", userId: "user-1" }, () => {
      log.info({ to: "x@y.z" }, "hello");
    });
    expect(lines[0]).toMatchObject({
      level: "info",
      msg: "hello",
      requestId: "req-9",
      tenantId: "tenant-1",
      userId: "user-1",
      service: "hub-api",
    });
  });

  it("redacts credentials", () => {
    const { log, lines } = capture();
    log.info({ smtp: { host: "h", pass: "hunter2" }, headers: { authorization: "Bearer x" }, secret: "s" }, "x");
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("Bearer x");
    expect(text).toContain("[REDACTED]");
  });

  it("only accepts safe caller-supplied request ids", () => {
    expect(sanitizeRequestId("abc-123_X.y")).toBe("abc-123_X.y");
    expect(sanitizeRequestId("bad id\nwith newline")).toBeUndefined();
    expect(sanitizeRequestId("x".repeat(200))).toBeUndefined();
  });
});

describe("env booleans", () => {
  it('treats the string "false" as false', () => {
    const env = parseEnv({
      SERVICE_KEY: "change-this-to-a-long-random-secret",
      AUTH_DISABLE_SIGNUP: "false",
      LOG_TO_DATABASE: "0",
      AUTH_TRUSTED_ORIGINS: "https://a.test, https://b.test",
    });
    expect(env.AUTH_DISABLE_SIGNUP).toBe(false);
    expect(env.LOG_TO_DATABASE).toBe(false);
    expect(env.AUTH_TRUSTED_ORIGINS).toEqual(["https://a.test", "https://b.test"]);
  });
});
