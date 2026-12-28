import { describe, expect, it } from "bun:test";

import {
  normalizeEmailPayload,
  normalizeResendPayload,
} from "../src/modules/email/service";
import { EmailModel, type EmailModel as EmailModelType } from "../src/modules/email/schema";

const baseEmail = {
  to: "team@example.com",
  subject: "Verify account",
  body: "Plain text",
} satisfies EmailModelType["sendBody"];

describe("normalizeEmailPayload", () => {
  it("promotes an HTML document in body to html with a text fallback", () => {
    const normalized = normalizeEmailPayload({
      ...baseEmail,
      body: "<!DOCTYPE html><html><body><h1>Verify Your Forum GenRe Account</h1><p>Click verify.</p></body></html>",
    });

    expect(normalized.html).toContain(
      "<h1>Verify Your Forum GenRe Account</h1>",
    );
    expect(normalized.body).toBe(
      "Verify Your Forum GenRe Account Click verify.",
    );
  });

  it("passes through display-only from values as a display name override", () => {
    const parsed = EmailModel.sendBody.parse({
      ...baseEmail,
      from: "Forum GenRe",
    });

    const normalized = normalizeEmailPayload(parsed);

    expect(normalized.from).toBe("Forum GenRe");
  });

  it("uses a single body field for both html and plain text", () => {
    const normalized = normalizeEmailPayload({
      ...baseEmail,
      body: "<h1>Verify account</h1><p>Click verify.</p>",
    });

    expect(normalized.body).toBe("Verify account Click verify.");
    expect(normalized.html).toBe("<h1>Verify account</h1><p>Click verify.</p>");
  });

  it("maps Resend-compatible payloads to the internal send body", () => {
    const parsed = EmailModel.resendSendBody.parse({
      from: "Rinci <hello@mail.rin.ci>",
      to: ["team@example.com", "ops@example.com"],
      subject: "System ready",
      html: "<strong>Ready</strong>",
    });

    expect(normalizeResendPayload(parsed)).toEqual({
      from: "Rinci <hello@mail.rin.ci>",
      to: "team@example.com, ops@example.com",
      subject: "System ready",
      body: "<strong>Ready</strong>",
    });
  });

  it("sends the text and the HTML of the caller as given", () => {
    const parsed = EmailModel.resendSendBody.parse({ to: "team@example.com", subject: "Hi", html: "<b>Hi</b>", text: "Hi\n\nthere" });
    expect(normalizeEmailPayload(normalizeResendPayload(parsed))).toMatchObject({ html: "<b>Hi</b>", body: "Hi\n\nthere" });
  });

  it("uses by as a display name alias when from is absent", () => {
    const parsed = EmailModel.resendSendBody.parse({
      by: "Forum GenRe Kabupaten Bogor",
      to: "team@example.com",
      subject: "Verify account",
      html: "<strong>Ready</strong>",
    });

    expect(normalizeResendPayload(parsed).from).toBe(
      "Forum GenRe Kabupaten Bogor",
    );
  });

  it("keeps an explicit from value ahead of by", () => {
    const parsed = EmailModel.resendSendBody.parse({
      from: "Rinci <hello@mail.rin.ci>",
      by: "Forum GenRe Kabupaten Bogor",
      to: "team@example.com",
      subject: "Verify account",
      html: "<strong>Ready</strong>",
    });

    expect(normalizeResendPayload(parsed).from).toBe("Rinci <hello@mail.rin.ci>");
  });
});
