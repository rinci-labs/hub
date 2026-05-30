import { describe, expect, it } from "bun:test";

import { parseEmailProviderOrder, parseEnv } from "../src/config/env.shared";

const baseEnv = {
  SERVICE_KEY: "change-this-to-a-long-random-secret",
  SMTP_HOST: "mail.example.com",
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
      "noreply",
      "ryu",
    ]);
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
      SMTP_DEFAULT_FROM: "hello@mailer.kta.blue",
    });

    expect(env.SMTP_ACCOUNTS[0]?.defaultFrom).toBe("hello@mailer.kta.blue");
  });

  it("defaults Resend sender to the verified send.rin.ci domain", () => {
    expect(parseEnv(baseEnv).RESEND_DEFAULT_FROM).toBe("noreply@send.rin.ci");
  });

});
