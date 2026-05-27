import { describe, expect, it } from "bun:test";

import { normalizeEmailPayload } from "../src/modules/email/service";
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

  it("accepts and removes display-only from values so configured senders are used", () => {
    const parsed = EmailModel.sendBody.parse({
      ...baseEmail,
      from: "Forum GenRe",
    });

    const normalized = normalizeEmailPayload(parsed);

    expect(normalized.from).toBeUndefined();
  });

  it("uses a single body field for both html and plain text", () => {
    const normalized = normalizeEmailPayload({
      ...baseEmail,
      body: "<h1>Verify account</h1><p>Click verify.</p>",
    });

    expect(normalized.body).toBe("Verify account Click verify.");
    expect(normalized.html).toBe("<h1>Verify account</h1><p>Click verify.</p>");
  });
});
