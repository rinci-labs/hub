import { describe, expect, it } from "bun:test";

import { normalizeEmailPayload } from "../src/modules/email/service";
import type { EmailModel } from "../src/modules/email/schema";

const baseEmail = {
  to: "team@example.com",
  subject: "Verify account",
  body: "Plain text",
} satisfies EmailModel["sendBody"];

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

  it("keeps explicit html and plain-text body unchanged", () => {
    const normalized = normalizeEmailPayload({
      ...baseEmail,
      body: "Verify Your Forum GenRe Account",
      html: "<h1>Verify Your Forum GenRe Account</h1>",
    });

    expect(normalized).toEqual({
      ...baseEmail,
      body: "Verify Your Forum GenRe Account",
      html: "<h1>Verify Your Forum GenRe Account</h1>",
    });
  });
});
