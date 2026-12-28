import { afterEach, describe, expect, it } from "bun:test";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { applyBranding, defaultBranding, parseBranding } from "@/branding";
import { defaultApiBase } from "@/config";
import { Landing } from "@/landing";
import { count } from "./helpers";

afterEach(() => {
  applyBranding(defaultBranding);
});

const apiOrigin = defaultApiBase.replace(/\/$/, "");

describe("Landing", () => {
  it("shows the default headline, subtext and footer", () => {
    render(<Landing />);
    const headline = screen.getByRole("heading", { level: 1 });
    expect(headline.textContent).toBe(`${defaultBranding.landing.headline} ${defaultBranding.landing.headlineAccent}`);
    expect(screen.getByText(defaultBranding.landing.subtext)).toBeTruthy();
    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("link", { name: "RINCI" }).getAttribute("href")).toBe("https://rin.ci");
    expect(within(footer).getByRole("link", { name: "Source" }).getAttribute("href")).toBe(
      "https://github.com/rinci-labs/hub",
    );
    expect(within(footer).getByRole("link", { name: "Dashboard" }).getAttribute("href")).toBe("#/sign-in");
    expect(within(footer).getByRole("link", { name: "API reference" }).getAttribute("href")).toBe(`${apiOrigin}/openapi`);
  });

  it("takes headline, subtext and footer from the branding", () => {
    applyBranding(
      parseBranding({
        name: "Acme Mail",
        landing: { headline: "Mail for Acme", subtext: "Every message, on time." },
        footer: { label: "ACME", url: null, sourceUrl: null },
      }),
    );
    render(<Landing />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Mail for Acme");
    expect(screen.getByText("Every message, on time.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Acme Mail home" }).textContent).toContain("Acme Mail");
    const footer = screen.getByRole("contentinfo");
    // A label without a URL is plain text, and no source URL hides the link.
    expect(within(footer).getByText("ACME").tagName).toBe("SPAN");
    expect(count(within(footer).queryByRole("link", { name: "ACME" }))).toBe(0);
    expect(count(within(footer).queryByRole("link", { name: "Source" }))).toBe(0);
  });

  it("drops the footer label when branding sets it to null", () => {
    applyBranding(parseBranding({ footer: { label: null } }));
    render(<Landing />);
    expect(count(within(screen.getByRole("contentinfo")).queryByText("RINCI"))).toBe(0);
  });

  it("links Docs and Sign in from the main nav", () => {
    render(<Landing />);
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Docs" }).getAttribute("href")).toBe("#/docs");
    expect(within(nav).getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("#/sign-in");
    expect(within(nav).getByRole("link", { name: "How it works" }).getAttribute("href")).toBe("#how-it-works");
  });

  it("switches the API example tabs by click and arrow keys", async () => {
    const user = userEvent.setup({ delay: null });
    render(<Landing />);
    const tablist = await screen.findByRole("tablist", { name: "API examples" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Email", "AI", "Workflows"]);
    const panel = screen.getByRole("tabpanel");
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(panel.textContent).toContain("/api/emails");

    await user.click(tabs[1]!);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("tabpanel").textContent).toContain("/api/ai/chat");
    expect(screen.getByRole("tabpanel", { name: "AI" })).toBeTruthy();

    await user.keyboard("{ArrowRight}");
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[2]!);
    expect(screen.getByRole("tabpanel").textContent).toContain("/api/workflows/$WORKFLOW_ID/runs");

    await user.keyboard("{ArrowRight}");
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowLeft}");
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
  });

  it("points curl at the configured API base, not hub.rin.ci", async () => {
    const user = userEvent.setup({ delay: null });
    render(<Landing />);
    // The first example is readable before the tabs have loaded.
    expect(document.body.textContent).toContain(`curl ${apiOrigin}/api/emails`);
    expect((await screen.findByRole("tabpanel")).textContent).toContain(`curl ${apiOrigin}/api/emails`);
    for (const tab of within(screen.getByRole("tablist", { name: "API examples" })).getAllByRole("tab")) {
      await user.click(tab);
      expect(screen.getByRole("tabpanel").textContent).toContain(`curl ${apiOrigin}/api/`);
    }
    expect(apiOrigin).not.toContain("hub.rin.ci");
    expect(document.body.textContent).not.toContain("hub.rin.ci");
  });
});
