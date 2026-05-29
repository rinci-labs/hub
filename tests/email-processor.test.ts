import { describe, expect, it } from "bun:test";

import {
  formatEmailFromWithDisplayName,
  resolveResendSender,
  resolveZohoSender,
} from "../src/infra/processor";

describe("email from formatting", () => {
  it("adds the Rinci display name to a raw email", () => {
    expect(formatEmailFromWithDisplayName("noreply@example.com")).toBe(
      '"Rinci" <noreply@example.com>',
    );
  });

  it("replaces an existing display name while preserving the email address", () => {
    expect(formatEmailFromWithDisplayName("Rinci Hub <noreply@example.com>")).toBe(
      '"Rinci" <noreply@example.com>',
    );
  });

  it("uses the Resend sender before a request-level SMTP sender", () => {
    expect(
      resolveResendSender(
        "Rinci <hello@mailer.kta.blue>",
        "noreply@send.rin.ci",
      ),
    ).toBe('"Rinci" <noreply@send.rin.ci>');
  });

  it("falls back to the Zoho user when Zoho from is display-only", () => {
    expect(resolveZohoSender("Rinci", "hello@mail.rin.ci")).toBe(
      '"Rinci" <hello@mail.rin.ci>',
    );
  });

  it("applies a request display name override to the Zoho sender", () => {
    expect(
      resolveZohoSender("Rinci", "hello@mail.rin.ci", "Forum GenRe Kabupaten Bogor"),
    ).toBe('"Forum GenRe Kabupaten Bogor" <hello@mail.rin.ci>');
  });

  it("applies a request display name override to the Resend sender", () => {
    expect(
      resolveResendSender(undefined, "noreply@send.rin.ci", "Forum GenRe Kabupaten Bogor"),
    ).toBe('"Forum GenRe Kabupaten Bogor" <noreply@send.rin.ci>');
  });

  it("applies a display name override to a raw email", () => {
    expect(
      formatEmailFromWithDisplayName("noreply@example.com", "Forum GenRe Kabupaten Bogor"),
    ).toBe('"Forum GenRe Kabupaten Bogor" <noreply@example.com>');
  });

  it("preserves a Name <email> from string as-is via formatEmailFromWithDisplayName", () => {
    expect(formatEmailFromWithDisplayName("Forum GenRe <info@forum.com>")).toBe(
      '"Rinci" <info@forum.com>',
    );
  });
});
