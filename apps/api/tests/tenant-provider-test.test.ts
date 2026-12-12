import "./support/eden-env";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { app } from "../src/app";
import { resetEnvForTests } from "../src/config/env";
import { EmailTransportError } from "../src/config/email-transport";
import type { TenantProviderConfig } from "../src/db/schema";
import { logger } from "../src/libs/logger";
import { BlockedDestinationError, useOutboundResolverForTests } from "../src/libs/outbound";
import { useRedisClientForTests } from "../src/libs/redis";
import { SecretBox } from "../src/libs/secrets";
import { AuthRepository, type EmailEventInput } from "../src/modules/auth/repository";
import { AuthManager } from "../src/modules/auth/service";
import type { AuthContext, AuthScope, TenantRole, UserRole } from "../src/modules/auth/types";
import {
  assertSenderAllowed,
  isPermanentSendError,
  providerDefaultSender,
  SenderNotAllowedError,
  sendThroughTenantProvider,
  type TenantRoute,
} from "../src/modules/email/tenant-send";
import { PROVIDER_TESTS_PER_MINUTE } from "../src/modules/tenants/quota";
import { TenantRepository, type DbTenantEmailProvider } from "../src/modules/tenants/repository";
import { providerSecretAad, redactSecret } from "../src/modules/tenants/service";
import { UsageMeter, type UsageInput } from "../src/modules/usage/meter";

/**
 * POST /api/tenants/current/email-providers/:id/test, driven in-process with
 * app.handle(). AuthManager.authenticate returns `caller`; the provider
 * table, email events, usage meter and the provider's HTTPS API are stubs.
 */

const SECRET_KEY = "provider-test-route-secret-key-0123456789";
const box = new SecretBox(SECRET_KEY);
const SES_SECRET = "wJalrXUtnFEMI-super-secret-key";

const savedEnv = new Map<string, string | undefined>();
function setEnv(vars: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(vars)) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvForTests();
}

const realFetch = globalThis.fetch;
const original = {
  authenticate: AuthManager.authenticate,
  recordUsage: AuthRepository.recordUsage,
  recordLog: AuthRepository.recordLog,
  recordEmailEvent: AuthRepository.recordEmailEvent,
  findProvider: TenantRepository.findProvider,
  listVerifiedDomainNames: TenantRepository.listVerifiedDomainNames,
  meter: UsageMeter.record,
  logger: { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug },
};

// Each test gets its own tenant so the per-tenant test limit starts fresh.
let tenantId = "";
let caller: AuthContext;
let table: DbTenantEmailProvider[] = [];
let events: EmailEventInput[] = [];
let usage: UsageInput[] = [];
let requests: Request[] = [];
let respond: () => Response = () => Response.json({ MessageId: "ses-msg-1" });

function as(
  options: { method?: AuthContext["method"]; role?: TenantRole; scopes?: AuthScope[]; userRole?: UserRole } = {},
): AuthContext {
  return {
    user: { id: "user-1", email: "admin@acme.test", name: "Ada", role: options.userRole ?? "user" },
    method: options.method ?? "session",
    provider: "better-auth",
    scopes: options.scopes ?? ["user"],
    tenant: { id: tenantId, slug: "acme", name: "Acme", role: options.role ?? "admin", settings: {} },
  };
}

function seed(input: Partial<DbTenantEmailProvider> & { secret?: string } = {}): DbTenantEmailProvider {
  const id = input.id ?? crypto.randomUUID();
  const owner = input.tenantId ?? tenantId;
  const { secret = SES_SECRET, ...rest } = input;
  const row: DbTenantEmailProvider = {
    id,
    tenantId: owner,
    name: "ses-main",
    type: "ses",
    priority: 0,
    enabled: true,
    config: { region: "eu-west-1", accessKeyId: "AKIATEST", defaultFrom: "noreply@acme.test" },
    secretCiphertext: box.encrypt(secret, providerSecretAad(owner, id)),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...rest,
  };
  table.push(row);
  return row;
}

function testSend(id: string, json: unknown = { to: "someone@example.com" }, authorized = true) {
  return app.handle(
    new Request(`http://localhost/api/tenants/current/email-providers/${id}/test`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(authorized ? { authorization: "Bearer hub_test" } : {}) },
      body: JSON.stringify(json),
    }),
  );
}

beforeAll(() => {
  setEnv({ TENANT_SECRET_KEY: SECRET_KEY });
  logger.info = (() => {}) as typeof logger.info;
  logger.warn = (() => {}) as typeof logger.warn;
  logger.error = (() => {}) as typeof logger.error;
  logger.debug = (() => {}) as typeof logger.debug;
});

afterAll(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvForTests();
  Object.assign(logger, original.logger);
});

beforeEach(() => {
  tenantId = crypto.randomUUID();
  caller = as();
  table = [];
  events = [];
  usage = [];
  requests = [];
  respond = () => Response.json({ MessageId: "ses-msg-1" });
  useRedisClientForTests(null);
  useOutboundResolverForTests(async () => [{ address: "93.184.216.34" }]);
  AuthManager.authenticate = async (request: Request) => (request.headers.get("authorization") ? caller : null);
  AuthRepository.recordUsage = async () => {};
  AuthRepository.recordLog = async () => {};
  AuthRepository.recordEmailEvent = async (input) => {
    events.push(input);
  };
  UsageMeter.record = async (input) => {
    usage.push(input);
  };
  TenantRepository.findProvider = async (owner, id) =>
    table.find((row) => row.tenantId === owner && row.id === id) ?? null;
  TenantRepository.listVerifiedDomainNames = async () => ["acme.test"];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return respond();
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  AuthManager.authenticate = original.authenticate;
  AuthRepository.recordUsage = original.recordUsage;
  AuthRepository.recordLog = original.recordLog;
  AuthRepository.recordEmailEvent = original.recordEmailEvent;
  TenantRepository.findProvider = original.findProvider;
  TenantRepository.listVerifiedDomainNames = original.listVerifiedDomainNames;
  UsageMeter.record = original.meter;
  useRedisClientForTests(undefined);
  useOutboundResolverForTests(null);
});

describe("provider test route: access", () => {
  it("answers 401 without credentials", async () => {
    const row = seed();
    const response = await testSend(row.id, { to: "someone@example.com" }, false);
    expect(response.status).toBe(401);
    expect(requests).toHaveLength(0);
  });

  it("refuses tenant members, and API keys without emails:send", async () => {
    const row = seed();
    caller = as({ role: "member" });
    expect((await testSend(row.id)).status).toBe(403);
    caller = as({ method: "api_key", scopes: ["user"] });
    expect((await testSend(row.id)).status).toBe(403);
    caller = as({ method: "api_key", scopes: ["emails:send"], role: "member" });
    expect((await testSend(row.id)).status).toBe(403);
    expect(requests).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it("lets an admin's API key with emails:send and a platform admin send", async () => {
    const row = seed();
    caller = as({ method: "api_key", scopes: ["emails:send"] });
    expect(await (await testSend(row.id)).json()).toMatchObject({ ok: true });
    caller = as({ method: "service_key", scopes: ["*"], role: "member", userRole: "admin" });
    expect(await (await testSend(row.id)).json()).toMatchObject({ ok: true });
  });

  it("answers 404 for an unknown id and for another tenant's provider", async () => {
    const other = seed({ tenantId: crypto.randomUUID() });
    expect((await testSend(crypto.randomUUID())).status).toBe(404);
    expect((await testSend(other.id)).status).toBe(404);
    expect(requests).toHaveLength(0);
  });

  it("answers 400 for a bad recipient or unknown fields", async () => {
    const row = seed();
    expect((await testSend(row.id, { to: "not-an-email" })).status).toBe(400);
    expect((await testSend(row.id, { to: "a@example.com", from: "x@evil.test" })).status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it("limits test sends per tenant", async () => {
    const row = seed();
    respond = () => Response.json({ MessageId: "m" });
    for (let i = 0; i < PROVIDER_TESTS_PER_MINUTE; i++) {
      expect((await testSend(row.id)).status).toBe(200);
    }
    expect((await testSend(row.id)).status).toBe(429);
  });
});

describe("provider test route: sending", () => {
  it("sends through only that provider, even when it is disabled, and records a sent event", async () => {
    const row = seed({ enabled: false });
    seed({ name: "other", config: { region: "us-east-1", accessKeyId: "AKIAOTHER", defaultFrom: "a@acme.test" } });

    const response = await testSend(row.id, { to: "someone@example.com", subject: "Hello" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: true,
      messageId: "ses-msg-1",
      provider: { id: row.id, name: "ses-main", type: "ses" },
    });
    expect(typeof body.durationMs).toBe("number");

    expect(requests.map((request) => request.url)).toEqual([
      "https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails",
    ]);
    const sent = (await requests[0]!.json()) as { FromEmailAddress: string; Destination: { ToAddresses: string[] } };
    expect(sent.FromEmailAddress).toBe('"Ada" <noreply@acme.test>');
    expect(sent.Destination.ToAddresses).toEqual(["someone@example.com"]);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "sent",
      provider: "ses",
      providerId: row.id,
      messageId: "ses-msg-1",
      to: "someone@example.com",
      subject: "Hello",
      metadata: { test: true, providerId: row.id },
    });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ tenantId, kind: "email", provider: "tenant:ses-main" });
  });

  it("answers ok: false with the provider's error, without the secret, and records a failed event", async () => {
    const row = seed();
    respond = () =>
      Response.json(
        { message: `The security token ${SES_SECRET} is invalid` },
        { status: 403, headers: { "x-amzn-errortype": "InvalidClientTokenId:http://internal" } },
      );

    const response = await testSend(row.id);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(SES_SECRET);
    const body = JSON.parse(text);
    expect(body).toMatchObject({ ok: false, retryable: false, provider: { id: row.id } });
    expect(body.error).toContain("SES send failed (403)");
    expect(body.error).toContain("[redacted]");

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "failed", provider: "ses", metadata: { test: true, providerId: row.id } });
    expect(JSON.stringify(events)).not.toContain(SES_SECRET);
    expect(usage).toHaveLength(0);
  });

  it("marks a server error from the provider as retryable", async () => {
    const row = seed();
    respond = () => Response.json({ message: "Service unavailable" }, { status: 503 });
    expect(await (await testSend(row.id)).json()).toMatchObject({ ok: false, retryable: true });
  });

  it("refuses a default sender outside the verified domains without calling the provider", async () => {
    const row = seed({ config: { region: "eu-west-1", accessKeyId: "AKIA", defaultFrom: "noreply@other.test" } });
    const body = await (await testSend(row.id)).json();
    expect(body).toMatchObject({ ok: false, retryable: false });
    expect(body.error).toContain('Sender domain "other.test" is not a verified domain');
    expect(requests).toHaveLength(0);
    expect(events[0]).toMatchObject({ status: "failed" });
  });

  it("refuses a provider without a default sender", async () => {
    const row = seed({ config: { region: "eu-west-1", accessKeyId: "AKIA" } });
    const body = await (await testSend(row.id)).json();
    expect(body).toMatchObject({ ok: false, retryable: false });
    expect(body.error).toContain('Provider "ses-main" has no default sender. Edit the provider and set Default sender');
  });

  it("refuses a private SMTP host as non-retryable", async () => {
    useOutboundResolverForTests(async () => [{ address: "10.0.0.5" }]);
    const row = seed({
      type: "smtp",
      name: "smtp-main",
      secret: "smtp-password",
      config: { host: "smtp.acme.test", port: 587, user: "mailer@acme.test" },
    });
    const body = await (await testSend(row.id)).json();
    expect(body).toMatchObject({ ok: false, retryable: false });
    expect(requests).toHaveLength(0);
  });

  it("reports a secret that cannot be decrypted", async () => {
    const row = seed();
    row.secretCiphertext = new SecretBox("another-key-entirely-0123456789-abcdef").encrypt("x", "y");
    const body = await (await testSend(row.id)).json();
    expect(body).toMatchObject({ ok: false, retryable: false });
    expect(body.error).toContain("could not be read");
  });
});

describe("shared tenant send module", () => {
  const route = (provider: TenantRoute["provider"], config: TenantProviderConfig): TenantRoute => ({
    source: "tenant",
    provider,
    providerId: "p-1",
    name: "main",
    config,
    secret: "re_secret",
  });

  it("picks the provider's default sender, else its SMTP user", () => {
    expect(providerDefaultSender(route("resend", { defaultFrom: "a@acme.test" }), "Acme")).toBe('"Acme" <a@acme.test>');
    expect(providerDefaultSender(route("smtp", { user: "mailer@acme.test" }))).toBe('"Rinci" <mailer@acme.test>');
    expect(() => providerDefaultSender(route("smtp", { user: "apikey" }))).toThrow(SenderNotAllowedError);
  });

  it("checks the sender domain only when domains are enforced", () => {
    expect(() => assertSenderAllowed("x@evil.test", null)).not.toThrow();
    expect(() => assertSenderAllowed("x@mail.acme.test", ["acme.test"])).not.toThrow();
    expect(() => assertSenderAllowed("x@evil.test", ["acme.test"])).toThrow(SenderNotAllowedError);
  });

  it("classifies permanent errors", () => {
    expect(isPermanentSendError(new EmailTransportError("bad key", false))).toBe(true);
    expect(isPermanentSendError(new EmailTransportError("busy", true))).toBe(false);
    expect(isPermanentSendError(new BlockedDestinationError("private"))).toBe(true);
    expect(isPermanentSendError(new SenderNotAllowedError("domain"))).toBe(true);
    expect(isPermanentSendError(new Error("smtp timeout"))).toBe(false);
  });

  it("sends through Resend with the idempotency key and returns the message id", async () => {
    respond = () => Response.json({ id: "re-1" });
    const id = await sendThroughTenantProvider(
      route("resend", {}),
      { from: "a@acme.test", to: "b@example.com", subject: "s", text: "t", idempotencyKey: "hub-email/job-1" },
      tenantId,
    );
    expect(id).toBe("re-1");
    expect(requests[0]!.headers.get("idempotency-key")).toBe("hub-email/job-1");
    expect(requests[0]!.headers.get("authorization")).toBe("Bearer re_secret");
  });

  it("rejects a blocked Resend endpoint before sending", async () => {
    useOutboundResolverForTests(async () => [{ address: "127.0.0.1" }]);
    await expect(
      sendThroughTenantProvider(
        route("resend", { endpoint: "https://internal.acme.test/emails" }),
        { from: "a@acme.test", to: "b@example.com", subject: "s", text: "t" },
        tenantId,
      ),
    ).rejects.toThrow(BlockedDestinationError);
    expect(requests).toHaveLength(0);
  });

  it("redacts every copy of a secret", () => {
    expect(redactSecret("key abcd and abcd", "abcd")).toBe("key [redacted] and [redacted]");
    expect(redactSecret("short", "ab")).toBe("short");
  });
});
