import { describe, expect, it } from "bun:test";

import {
  formatEmailFromWithDisplayName,
  resolveResendSender,
} from "../src/infra/processor";

describe("email from formatting", () => {
  it("adds the Forum GenRe Kabupaten Bogor display name to a raw email", () => {
    expect(formatEmailFromWithDisplayName("noreply@example.com")).toBe(
      '"Forum GenRe Kabupaten Bogor" <noreply@example.com>',
    );
  });

  it("replaces an existing display name while preserving the email address", () => {
    expect(formatEmailFromWithDisplayName("Rinci Hub <noreply@example.com>")).toBe(
      '"Forum GenRe Kabupaten Bogor" <noreply@example.com>',
    );
  });

  it("uses the Resend sender before a request-level SMTP sender", () => {
    expect(
      resolveResendSender(
        "Forum GenRe Kabupaten Bogor <hello@mailer.kta.blue>",
        "noreply@send.rin.ci",
      ),
    ).toBe('"Forum GenRe Kabupaten Bogor" <noreply@send.rin.ci>');
  });
});
