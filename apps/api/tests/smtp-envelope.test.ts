import { describe, expect, it } from "bun:test";

import { envelopeSender } from "../src/config/smtp";

describe("SMTP envelope sender", () => {
  it("uses the login when it is an email address", () => {
    expect(envelopeSender("mailer@acme.test", "Acme <hello@acme.test>")).toBe("mailer@acme.test");
  });

  it("uses the From address when the login is not an address (SendGrid, Postmark, SES SMTP)", () => {
    expect(envelopeSender("apikey", "Acme <hello@acme.test>")).toBe("hello@acme.test");
    expect(envelopeSender("AKIAEXAMPLE", "hello@acme.test")).toBe("hello@acme.test");
    expect(envelopeSender("server-token-123", { name: "Acme", address: "hi@acme.test" })).toBe("hi@acme.test");
  });

  it("falls back to the login when the From has no usable address", () => {
    expect(envelopeSender("apikey", undefined)).toBe("apikey");
    expect(envelopeSender("apikey", "not an address")).toBe("apikey");
  });
});

describe("SMTP error classification", () => {
  it("treats 5xx replies as permanent and 4xx as temporary", async () => {
    const { classifySmtpError } = await import("../src/modules/email/tenant-send");
    const { EmailTransportError } = await import("../src/config/email-transport");
    const permanent = classifySmtpError(Object.assign(new Error("553 5.1.3 bad address"), { responseCode: 553 }));
    expect(permanent).toBeInstanceOf(EmailTransportError);
    expect((permanent as InstanceType<typeof EmailTransportError>).retryable).toBe(false);
    const temporary = classifySmtpError(Object.assign(new Error("421 try later"), { responseCode: 421 }));
    expect((temporary as InstanceType<typeof EmailTransportError>).retryable).toBe(true);
  });

  it("leaves errors without a reply code (connection, timeout) untouched", async () => {
    const { classifySmtpError } = await import("../src/modules/email/tenant-send");
    const error = new Error("ECONNREFUSED");
    expect(classifySmtpError(error)).toBe(error);
  });
});
