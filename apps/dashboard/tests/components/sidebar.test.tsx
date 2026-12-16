import { afterEach, describe, expect, it, mock } from "bun:test";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarInset,
  SidebarNavLink,
  SidebarProvider,
  SidebarTrigger,
  SidebarUser,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";

/** SidebarInset's element: the parent of the test's <main>. */
const inset = () => screen.getByRole("main").parentElement!;

const Icon = () => <svg aria-hidden="true" data-testid="icon" />;

function Nav({ open = true, onNavigate }: { open?: boolean; onNavigate?: () => void }) {
  return (
    <TooltipProvider delay={0}>
      <SidebarProvider open={open}>
        <Sidebar>
          <SidebarContent>
            <SidebarGroup label="Mail">
              <SidebarNavLink active href="#/inbox" icon={<Icon />} label="Inbox" {...(onNavigate ? { onNavigate } : {})} />
              <SidebarNavLink active={false} href="#/domains" icon={<Icon />} label="Domains" />
            </SidebarGroup>
          </SidebarContent>
        </Sidebar>
        <SidebarInset>
          <SidebarTrigger />
          <main>page</main>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}

describe("SidebarNavLink (expanded)", () => {
  it("marks the active link with aria-current and the filled style", () => {
    render(<Nav />);
    const inbox = screen.getByRole("link", { name: "Inbox" });
    const domains = screen.getByRole("link", { name: "Domains" });

    expect(inbox.getAttribute("aria-current")).toBe("page");
    expect(domains.hasAttribute("aria-current")).toBe(false);

    // The styling difference is the behaviour: the current page sits on a
    // surface tile with a hairline edge; hovering another row only brightens
    // its text and never paints a background.
    expect(inbox.className).toMatch(/(^|\s)bg-sidebar-accent(\s|$)/);
    expect(inbox.className).toContain("ring-line");
    expect(inbox.className).toContain("[&_svg]:text-sidebar-foreground");
    expect(inbox.className).not.toContain("text-dim");
    expect(inbox.hasAttribute("data-active")).toBe(true);
    expect(domains.className).toContain("text-dim");
    expect(domains.className).toContain("data-[hovered]:bg-transparent");
    expect(domains.className).not.toMatch(/(^|\s)bg-sidebar-accent(\s|$)/);
    expect(domains.className).not.toContain("ring-line");
    // No accent colour or edge bar on any row.
    expect(inbox.className + domains.className).not.toContain("signal");
    expect(inbox.className + domains.className).not.toContain("before:");
    expect(domains.hasAttribute("data-active")).toBe(false);
  });

  it("links to its href and shows the visible label", () => {
    render(<Nav />);
    const domains = screen.getByRole("link", { name: "Domains" });
    expect(domains.getAttribute("href")).toBe("#/domains");
    expect(within(domains).getByText("Domains")).toBeTruthy();
    expect(domains.hasAttribute("aria-label")).toBe(false);
  });

  it("calls onNavigate when pressed", async () => {
    const user = userEvent.setup();
    const onNavigate = mock(() => {});
    render(<Nav onNavigate={onNavigate} />);
    await user.click(screen.getByRole("link", { name: "Inbox" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});

describe("SidebarNavLink (collapsed)", () => {
  it("hides the label text but keeps the accessible name", () => {
    render(<Nav open={false} />);
    const inbox = screen.getByRole("link", { name: "Inbox" });
    expect(inbox.getAttribute("aria-label")).toBe("Inbox");
    expect(within(inbox).queryByText("Inbox")).toBeNull();
    expect(inbox.getAttribute("aria-current")).toBe("page");
  });

  it("shows the label in a tooltip on keyboard focus", async () => {
    const user = userEvent.setup();
    render(<Nav open={false} />);
    expect(screen.queryByRole("tooltip")).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Inbox" }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Inbox");
  });
});

describe("SidebarUser", () => {
  function User({ open, onSignOut = () => {} }: { open: boolean; onSignOut?: () => void }) {
    return (
      <TooltipProvider delay={0}>
        <SidebarProvider open={open}>
          <SidebarUser
            avatar={<span>ME</span>}
            email="me@acme.dev"
            onSignOut={onSignOut}
            role="Owner, Acme"
            settingsHref="#/settings"
          />
          <SidebarInset>
            <main>page</main>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
    );
  }

  it("shows the email and role, and opens a menu with Settings and Sign out", async () => {
    const user = userEvent.setup();
    let signedOut = 0;
    render(<User onSignOut={() => (signedOut += 1)} open />);
    const trigger = screen.getByRole("button", { name: "Account menu for me@acme.dev" });
    expect(within(trigger).getByText("me@acme.dev")).toBeTruthy();
    expect(within(trigger).getByText("Owner, Acme")).toBeTruthy();
    await user.click(trigger);
    expect((await screen.findByRole("menuitem", { name: "Settings" })).getAttribute("href")).toBe("#/settings");
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(signedOut).toBe(1);
  });

  it("keeps only the avatar when collapsed", () => {
    render(<User open={false} />);
    expect(screen.queryByText("me@acme.dev")).toBeNull();
    expect(screen.getByRole("button", { name: "Account menu for me@acme.dev" })).toBeTruthy();
  });
});

describe("SidebarGroup", () => {
  it("shows its label above a named list when expanded", () => {
    render(<Nav />);
    const list = screen.getByRole("list", { name: "Mail" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Mail")).toBeTruthy();
  });

  it("swaps the label for a divider when collapsed, keeping the list name", () => {
    render(<Nav open={false} />);
    expect(screen.queryByText("Mail")).toBeNull();
    const list = screen.getByRole("list", { name: "Mail" });
    const divider = list.previousElementSibling!;
    expect(divider.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("SidebarInset", () => {

  it("keeps clear of the full sidebar when open", () => {
    render(<Nav />);
    expect(inset().className).toContain("ml-[var(--sidebar-width)]");
  });

  it("keeps clear of the icon rail when collapsed", () => {
    render(<Nav open={false} />);
    expect(inset().className).toContain("ml-[var(--sidebar-width-icon)]");
    expect(inset().className).not.toContain("ml-[var(--sidebar-width)]");
  });

  it("toggles between the two with the sidebar trigger", async () => {
    const user = userEvent.setup();
    render(
      <SidebarProvider>
        <SidebarInset>
          <SidebarTrigger />
          <main>page</main>
        </SidebarInset>
      </SidebarProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Toggle sidebar" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(inset().className).toContain("ml-[var(--sidebar-width)]");
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(inset().className).toContain("ml-[var(--sidebar-width-icon)]");
  });
});

describe("Sidebar on a phone", () => {
  const originalMatchMedia = window.matchMedia;
  afterEach(() => {
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: originalMatchMedia });
  });

  it("drops the inset margin and never collapses the links", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes("max-width"),
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      }),
    });
    render(
      <SidebarProvider open={false}>
        <SidebarInset>
          <ul>
            <SidebarNavLink active href="#/inbox" icon={<Icon />} label="Inbox" />
          </ul>
          <main>page</main>
        </SidebarInset>
      </SidebarProvider>,
    );
    expect(inset().className).not.toContain("ml-[");
    const inbox = screen.getByRole("link", { name: "Inbox" });
    expect(within(inbox).getByText("Inbox")).toBeTruthy();
  });
});
