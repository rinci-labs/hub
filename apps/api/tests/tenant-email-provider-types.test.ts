import { afterEach, describe, expect, it, mock } from "bun:test";
import { UnrecoverableError } from "bullmq";

import * as realRouting from "../src/modules/email/routing";
import type { DeliveryPlan, DeliveryRoute } from "../src/modules/email/routing";
import { DEFAULT_TENANT_ID, type TenantProviderConfig } from "../src/db/schema";

// Delegate to the real planner unless a test installs a plan, so other test
// files in the same process see the usual behaviour.
const realPlanDelivery = realRouting.planDelivery;
let plan: DeliveryPlan | null = null;
mock.module("../src/modules/email/routing", () => ({
  ...realRouting,
  planDelivery: (tenantId: string | null | undefined) => (plan ? Promise.resolve(plan) : realPlanDelivery(tenantId)),
}));

const { EmailProcessor, isPermanentSendError } = await import("../src/infra/processor");
const { TenantModel, providerConfigError } = await import("../src/modules/tenants/schema");
const { SmtpTransport, smtpTlsOptions } = await import("../src/config/smtp");
const { EmailTransportError } = await import("../src/config/email-transport");
const { BlockedDestinationError } = await import("../src/libs/outbound");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  plan = null;
});

function tenantRoute(
  provider: DeliveryRoute["provider"],
  config: TenantProviderConfig,
  name = `${provider}-1`,
): DeliveryRoute {
  return { source: "tenant", provider, providerId: `id-${name}`, name, config, secret: "c2VjcmV0" };
}

function usePlan(routes: DeliveryRoute[]): void {
  plan = { tenantId: DEFAULT_TENANT_ID, routes, allowedDomains: null };
}

const job = {
  to: "user@example.com",
  subject: "Hello",
  body: "World",
  from: "noreply@acme.dev",
} as ConstructorParameters<typeof EmailProcessor>[0];

describe("tenant provider config validation", () => {
  const create = (body: Record<string, unknown>) =>
    TenantModel.createProviderBody.safeParse({ name: "p", secret: "s", ...body });

  it("accepts an SES provider with a region and access key id", () => {
    const result = create({ type: "ses", config: { region: "eu-west-1", accessKeyId: "AKIA1", configurationSet: "hub", defaultFrom: "noreply@acme.dev" } });
    expect(result.success).toBe(true);
  });

  it("rejects an SES provider with a bad region or no access key id", () => {
    for (const region of ["", "eu-west", "EU-WEST-1", "email.evil.com", "us-east-1/../x"]) {
      expect(create({ type: "ses", config: { region, accessKeyId: "AKIA1" } }).success).toBe(false);
    }
    expect(create({ type: "ses", config: { region: "us-east-1" } }).success).toBe(false);
  });

  it("rejects a tenant-supplied host or endpoint for SES", () => {
    expect(providerConfigError("ses", { region: "us-east-1", accessKeyId: "A", defaultFrom: "noreply@acme.dev", host: "smtp.evil.com" })).toContain(
      "config.host",
    );
    expect(
      providerConfigError("ses", { region: "us-east-1", accessKeyId: "A", defaultFrom: "noreply@acme.dev", endpoint: "https://evil.com" }),
    ).toContain("config.endpoint");
  });

  it("accepts an ACS provider only with a communication.azure.com endpoint", () => {
    expect(create({ type: "acs", config: { endpoint: "https://acme.communication.azure.com", defaultFrom: "noreply@acme.dev" } }).success).toBe(true);
    expect(create({ type: "acs", config: { endpoint: "https://evil.example.com" } }).success).toBe(false);
    expect(create({ type: "acs", config: { endpoint: "http://acme.communication.azure.com" } }).success).toBe(false);
    expect(create({ type: "acs", config: {} }).success).toBe(false);
  });

  it("keeps the SMTP rules and accepts a TLS mode", () => {
    const smtp = { host: "smtp.acme.dev", port: 2587, user: "mailer@acme.dev" };
    expect(create({ type: "smtp", config: { ...smtp, tls: "starttls" } }).success).toBe(true);
    expect(create({ type: "zoho", config: { ...smtp, tls: "implicit" } }).success).toBe(true);
    expect(create({ type: "smtp", config: { ...smtp, tls: "ssl" } }).success).toBe(false);
    expect(create({ type: "smtp", config: { host: "smtp.acme.dev" } }).success).toBe(false);
    expect(create({ type: "smtp", config: { ...smtp, region: "us-east-1" } }).success).toBe(false);
  });

  it("requires a default sender where the provider has no address to fall back on", () => {
    expect(providerConfigError("ses", { region: "us-east-1", accessKeyId: "A" })).toContain("config.defaultFrom");
    expect(providerConfigError("acs", { endpoint: "https://acme.communication.azure.com" })).toContain("config.defaultFrom");
    expect(providerConfigError("resend", {})).toContain("config.defaultFrom");
    // SendGrid-style login: not an address, so a default sender is needed.
    expect(providerConfigError("smtp", { host: "smtp.sendgrid.net", port: 587, user: "apikey" })).toContain("config.defaultFrom");
    expect(
      providerConfigError("smtp", { host: "smtp.sendgrid.net", port: 587, user: "apikey", defaultFrom: "Acme <hi@acme.dev>" }),
    ).toBeNull();
    // A login that is an address still works without one.
    expect(providerConfigError("smtp", { host: "smtp.gmail.com", port: 587, user: "me@acme.dev" })).toBeNull();
    expect(providerConfigError("ses", { region: "us-east-1", accessKeyId: "A", defaultFrom: "not-an-address" })).toContain(
      "must be an email address",
    );
  });

  it("keeps Resend free of SMTP fields", () => {
    expect(create({ type: "resend", config: { defaultFrom: "noreply@acme.dev" } }).success).toBe(true);
    expect(create({ type: "resend", config: { tls: "auto" } }).success).toBe(false);
  });
});

describe("SMTP TLS mode", () => {
  it("keeps the platform behaviour when no mode is given", () => {
    expect(smtpTlsOptions(465)).toEqual({ secure: true, requireTLS: false });
    expect(smtpTlsOptions(587)).toEqual({ secure: false, requireTLS: true });
    expect(smtpTlsOptions(2465)).toEqual({ secure: false, requireTLS: false });
    expect(smtpTlsOptions(2587)).toEqual({ secure: false, requireTLS: false });
    expect(smtpTlsOptions(1025)).toEqual({ secure: false, requireTLS: false });
  });

  it("maps auto by port, including 2465 and 2587", () => {
    expect(smtpTlsOptions(465, "auto")).toEqual({ secure: true, requireTLS: false });
    expect(smtpTlsOptions(2465, "auto")).toEqual({ secure: true, requireTLS: false });
    expect(smtpTlsOptions(587, "auto")).toEqual({ secure: false, requireTLS: true });
    expect(smtpTlsOptions(2587, "auto")).toEqual({ secure: false, requireTLS: true });
    expect(smtpTlsOptions(25, "auto")).toEqual({ secure: false, requireTLS: false });
    expect(smtpTlsOptions(1025, "auto")).toEqual({ secure: false, requireTLS: false });
  });

  it("forces the mode when one is chosen", () => {
    expect(smtpTlsOptions(25, "starttls")).toEqual({ secure: false, requireTLS: true });
    expect(smtpTlsOptions(465, "starttls")).toEqual({ secure: false, requireTLS: true });
    expect(smtpTlsOptions(587, "implicit")).toEqual({ secure: true, requireTLS: false });
  });

  it("passes the mapping to nodemailer", () => {
    const transport = new SmtpTransport({ host: "smtp.acme.dev", port: 2587, tls: "auto" }, { user: "u", pass: "p" });
    const options = (transport as unknown as { transporter: { options: Record<string, unknown> } }).transporter.options;
    expect(options.secure).toBe(false);
    expect(options.requireTLS).toBe(true);
  });
});

describe("processor routing to HTTPS API providers", () => {
  it("sends through a tenant SES provider", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return Response.json({ MessageId: "ses-1" });
    }) as typeof fetch;
    usePlan([tenantRoute("ses", { region: "us-west-2", accessKeyId: "AKIA1" })]);

    expect(await new EmailProcessor(job, "job-1").process()).toBe("ses-1");
    expect(urls).toEqual(["https://email.us-west-2.amazonaws.com/v2/email/outbound-emails"]);
  });

  it("sends through a tenant ACS provider with a bare sender address", async () => {
    const requests: Request[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return Response.json({ id: "op-1", status: "Running" }, { status: 202 });
    }) as typeof fetch;
    usePlan([tenantRoute("acs", { endpoint: "https://acme.communication.azure.com" })]);

    const processor = new EmailProcessor({ ...job, from: { email: "noreply@acme.dev", name: "Acme" } }, "job-2");
    expect(await processor.process()).toBe("op-1");
    expect(requests[0]!.url).toBe("https://acme.communication.azure.com/emails:send?api-version=2023-03-31");
    expect((await requests[0]!.json()).senderAddress).toBe("noreply@acme.dev");
  });

  it("falls back to the next provider when the first rejects the email", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1
        ? Response.json({ message: "not verified" }, { status: 400 })
        : Response.json({ id: "op-2" }, { status: 202 });
    }) as typeof fetch;
    usePlan([
      tenantRoute("ses", { region: "us-east-1", accessKeyId: "AKIA1" }),
      tenantRoute("acs", { endpoint: "https://acme.communication.azure.com" }),
    ]);
    expect(await new EmailProcessor(job, "job-3").process()).toBe("op-2");
  });

  it("does not retry when every provider rejects the email for good", async () => {
    globalThis.fetch = (async () => Response.json({ message: "not verified" }, { status: 400 })) as typeof fetch;
    usePlan([tenantRoute("ses", { region: "us-east-1", accessKeyId: "AKIA1" })]);
    const error = await new EmailProcessor(job, "job-4").process().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toContain("SES send failed (400)");
  });

  it("keeps the job retryable on a rate limit or server error", async () => {
    globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;
    usePlan([tenantRoute("acs", { endpoint: "https://acme.communication.azure.com" })]);
    const error = await new EmailProcessor(job, "job-5").process().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(EmailTransportError);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
  });

  it("classifies permanent send errors", () => {
    expect(isPermanentSendError(new EmailTransportError("x", false))).toBe(true);
    expect(isPermanentSendError(new EmailTransportError("x", true))).toBe(false);
    expect(isPermanentSendError(new BlockedDestinationError("x"))).toBe(true);
    expect(isPermanentSendError(new Error("smtp timeout"))).toBe(false);
  });
});
