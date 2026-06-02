import { describe, expect, it } from "bun:test";

import { parseEmailProviderOrder, parseEnv } from "../src/config/env.shared";

const baseEnv = {
  SERVICE_KEY: "change-this-to-a-long-random-secret",
  SMTP_HOST: "mail.rin.ci",
  SMTP_PORT: "587",
  SMTP_DEFAULT_PASS: "default-pass",
  SMTP_RYU_PASS: "ryu-pass",
};

describe("env provider order", () => {
  it("parses provider order as a normalized unique list", () => {
    expect(parseEmailProviderOrder(" zoho, resend, smtp, zoho ")).toEqual([
      "zoho",
      "resend",
      "smtp",
    ]);
  });

  it("rejects unknown providers", () => {
    expect(() => parseEmailProviderOrder("smtp,mailgun")).toThrow();
  });

  it("adds provider order to parsed env", () => {
    const env = parseEnv({
      ...baseEnv,
      EMAIL_PROVIDER_ORDER: "resend,smtp",
    });

    expect(env.EMAIL_PROVIDER_ORDER).toEqual(["resend", "smtp"]);
    expect(env.SMTP_ACCOUNTS.map((account) => account.id)).toEqual([
      "hello",
      "ryu",
    ]);
    expect(env.SMTP_ACCOUNTS[0]?.user).toBe("hello@mail.rin.ci");
  });

  it("defaults to SMTP, Zoho, then Resend provider order", () => {
    const env = parseEnv(baseEnv);

    expect(env.EMAIL_PROVIDER_ORDER).toEqual(["smtp", "zoho", "resend"]);
  });

  it("does not require SMTP secrets for non-email routes at boot", () => {
    const env = parseEnv({
      SERVICE_KEY: "change-this-to-a-long-random-secret",
    });

    expect(env.SMTP_HOST).toBe("mail.rin.ci");
    expect(env.SMTP_PORT).toBe(587);
    expect(env.SMTP_ACCOUNTS).toEqual([]);
  });

  it("adds Zoho SMTP settings to parsed env", () => {
    const env = parseEnv({
      ...baseEnv,
      ZOHO_SMTP_USER: "hello@example.com",
      ZOHO_SMTP_PASS: "zoho-pass",
    });

    expect(env.ZOHO_SMTP_HOST).toBe("smtp.zoho.com");
    expect(env.ZOHO_SMTP_PORT).toBe(465);
  });

  it("allows SMTP default sender config to be an email address", () => {
    const env = parseEnv({
      ...baseEnv,
      SMTP_DEFAULT_FROM: "hello@mail.rin.ci",
    });

    expect(env.SMTP_ACCOUNTS[0]?.defaultFrom).toBe("hello@mail.rin.ci");
  });

  it("allows overriding the SMTP login user while keeping the API account id stable", () => {
    const env = parseEnv({
      ...baseEnv,
      SMTP_DEFAULT_USER: "ops@mail.rin.ci",
    });

    expect(env.SMTP_ACCOUNTS[0]).toMatchObject({
      id: "hello",
      user: "ops@mail.rin.ci",
      defaultFrom: "ops@mail.rin.ci",
    });
  });

  it("defaults Resend sender to the verified send.rin.ci domain", () => {
    expect(parseEnv(baseEnv).RESEND_DEFAULT_FROM).toBe("noreply@send.rin.ci");
  });

  it("adds optional Redis Cloudflare Access tunnel settings", () => {
    const env = parseEnv({
      ...baseEnv,
      REDIS_TUNNEL_HOSTNAME: "dragonfly-mail.rin.ci",
      REDIS_TUNNEL_LOCAL_PORT: "16379",
    });

    expect(env.REDIS_TUNNEL_HOSTNAME).toBe("dragonfly-mail.rin.ci");
    expect(env.REDIS_TUNNEL_LOCAL_HOST).toBe("127.0.0.1");
    expect(env.REDIS_TUNNEL_LOCAL_PORT).toBe(16379);
  });

});
