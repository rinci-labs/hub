import { describe, expect, it } from "bun:test";
import { renderAuthEmail } from "../src/libs/auth-emails";

const email = {
  subject: "Join <b>Acme</b>",
  preview: "Hi",
  heading: "Join <script>alert(1)</script>",
  paragraphs: ['Ada "the boss" & co'],
  details: [{ label: "Invited by", value: "<img src=x onerror=alert(1)>" }],
  action: { label: "Open", url: "https://hub.test/x?a=1&b=%22" },
  note: "Not you? Ignore it.",
};

describe("renderAuthEmail", () => {
  it("turns nothing someone typed into markup, and keeps the link whole", () => {
    const { html } = renderAuthEmail("Acme <Mail>", email);
    expect(html).not.toMatch(/<script|<img|<b>/);
    expect(html).toContain("Acme &lt;Mail&gt;");
    expect(html).toContain('href="https://hub.test/x?a=1&amp;b=%22"');
  });

  it("says the same as plain text, unescaped", () => {
    const { body } = renderAuthEmail("Acme", email);
    for (const part of [email.heading, email.paragraphs[0]!, "Invited by: <img src=x onerror=alert(1)>", email.action.url, email.note]) {
      expect(body).toContain(part);
    }
  });
});
