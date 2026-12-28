import { describe, expect, it, mock } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthSession, TenantRole } from "@/api";
import { TenantPage } from "@/dashboard/tenant-page";
import { TenantSwitcher } from "@/dashboard/tenant-switcher";
import {
  chooseOption,
  chooseRowAction,
  count,
  dialogsClosed,
  fakeApi,
  findDialog,
  makeDomain,
  makeInvitation,
  makeMember,
  makeProvider,
  makeSession,
  makeTenant,
  menuItemDisabled,
  openRowMenu,
  optionLabels,
  renderPage,
} from "./helpers";

function renderTenant(session: AuthSession = makeSession(), overrides: Parameters<typeof fakeApi>[0] = {}) {
  const { fake, client } = fakeApi(overrides);
  const utils = renderPage(<TenantPage cacheKey="test" client={client} session={session} />);
  return { ...utils, fake };
}

async function openPeople(_user: ReturnType<typeof renderPage>["user"]) {
  await screen.findByText("Members");
}

function stepButton(label: string) {
  return screen.getByRole("button", { name: new RegExp(`^${label}`) });
}

describe("TenantPage", () => {
  it("asks to create a tenant when the session has none", () => {
    renderTenant(makeSession({ tenant: null }));
    expect(screen.getByText(/You are not in a tenant yet/)).toBeTruthy();
    expect(count(screen.queryByRole("tablist"))).toBe(0);
  });

  describe("TenantSummary checklist", () => {
    it("lists three steps to do for a fresh tenant", async () => {
      renderTenant();
      expect(await screen.findByText("3 steps left")).toBeTruthy();
      expect(stepButton("Verify a sender domain").textContent).toContain("(to do)");
      expect(stepButton("Connect an email provider").textContent).toContain("(to do)");
      expect(stepButton("Invite your team").textContent).toContain("(to do)");
      expect(screen.getByText("Email can only be sent from a domain you have proven you own.")).toBeTruthy();
      expect(screen.getByText("No provider yet, so emails from this tenant cannot be delivered.")).toBeTruthy();
      expect(screen.getByText(/You are the only member/)).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Acme" })).toBeTruthy();
      expect(screen.getByText(/You are its owner/)).toBeTruthy();
    });

    it("shows Ready to send when every step is done", async () => {
      renderTenant(makeSession(), {
        tenantDomains: async () => ({
          domains: [makeDomain({ status: "verified" }), makeDomain({ id: "d-2", domain: "b.dev" })],
        }),
        tenantProviders: async () => ({ providers: [makeProvider(), makeProvider({ id: "p-2", enabled: false })] }),
        tenantMembers: async () => ({ members: [makeMember(), makeMember({ userId: "u-me", email: "me@acme.dev" })] }),
      });
      expect(await screen.findByText("Ready to send")).toBeTruthy();
      expect(screen.getByText("1 verified, 1 waiting for DNS.")).toBeTruthy();
      expect(screen.getByText("1 active. Lower priority numbers are tried first.")).toBeTruthy();
      expect(screen.getByText("2 members.")).toBeTruthy();
      for (const label of ["Verify a sender domain", "Connect an email provider", "Invite your team"]) {
        expect(stepButton(label).textContent).toContain("(done)");
      }
    });

    it("explains a pending domain, platform providers and an unenforced domain rule", async () => {
      renderTenant(makeSession(), {
        currentTenant: async () => makeTenant({ settings: { allowPlatformProviders: true } }),
        tenantDomains: async () => ({ domains: [makeDomain()] }),
      });
      expect(await screen.findByText(/Added, waiting for the DNS record/)).toBeTruthy();
      expect(screen.getByText(/Using the platform's providers/)).toBeTruthy();
      expect(await screen.findByText("2 steps left")).toBeTruthy();
    });

    it("marks the domain step done when verified domains are not enforced, and flags suspension", async () => {
      renderTenant(makeSession({ platformAdmin: true }), {
        currentTenant: async () => makeTenant({ status: "suspended", settings: { enforceVerifiedDomains: false } }),
      });
      expect(await screen.findByText(/Not required for this tenant/)).toBeTruthy();
      expect(stepButton("Verify a sender domain").textContent).toContain("(done)");
      expect(screen.getByText("Suspended")).toBeTruthy();
      expect(screen.getByText(/You are a platform admin/)).toBeTruthy();
      expect(screen.getByText("2 steps left")).toBeTruthy();
    });

    it("moves focus to the members list from the team step", async () => {
      const { user } = renderTenant();
      await screen.findByText("3 steps left");
      await user.click(stepButton("Invite your team"));
      const members = document.getElementById("tenant-members")!;
      expect(members.contains(document.activeElement)).toBe(true);
    });

    it("opens the Email page from the domain and provider steps", async () => {
      window.location.hash = "#/tenant";
      const { user } = renderTenant();
      await screen.findByText("3 steps left");
      await user.click(stepButton("Verify a sender domain"));
      expect(window.location.hash).toBe("#/email");
      window.location.hash = "#/tenant";
      await user.click(stepButton("Connect an email provider"));
      expect(window.location.hash).toBe("#/email");
    });
  });

  describe("layout", () => {
    it("lists members, invitations and tenant settings, and points to the Email page for sending", async () => {
      renderTenant();
      expect(await screen.findByText("Members")).toBeTruthy();
      expect(screen.getByText("Invitations")).toBeTruthy();
      expect(screen.getByText("Tenant settings")).toBeTruthy();
      expect(count(screen.queryByRole("tablist"))).toBe(0);
      expect(count(screen.queryByText("Sender domains"))).toBe(0);
      expect(count(screen.queryByText("Email providers"))).toBe(0);
      expect(screen.getByText(/Sending is managed on the Email page/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Open Email" }).getAttribute("href")).toBe("#/email");
    });

    it("shows the tenant's limits and rules, with defaults for unset ones", async () => {
      renderTenant(makeSession(), {
        currentTenant: async () =>
          makeTenant({ settings: { requestsPerMinute: 1200, enforceVerifiedDomains: true, allowAdhocSmtp: false } }),
      });
      expect(await screen.findByText("1,200 per minute")).toBeTruthy();
      expect(screen.getByText("Required")).toBeTruthy();
      expect(screen.getByText("Not allowed")).toBeTruthy();
      expect(screen.getAllByText("Platform default").length).toBe(2);
    });
  });

  describe("members", () => {
    const members = [
      makeMember({ userId: "u-me", email: "me@acme.dev", name: null, role: "owner", apiKeyCount: 1 }),
      makeMember({ userId: "u-ada", email: "ada@acme.dev", name: "Ada", role: "member", apiKeyCount: 3 }),
      makeMember({ userId: "u-bob", email: "bob@acme.dev", name: null, role: "admin", apiKeyCount: 1 }),
    ];

    it("adds a member with a role", async () => {
      const { user, fake } = renderTenant();
      await openPeople(user);
      await user.click(screen.getAllByRole("button", { name: "Add member" })[0]!);
      const dialog = await findDialog("Add member");
      await user.type(within(dialog).getByLabelText(/Email/), "new@acme.dev");
      await chooseOption(user, "Role", "Admin");
      await user.click(within(dialog).getByRole("button", { name: "Add member" }));
      expect(fake.addTenantMember).toHaveBeenCalledWith({ email: "new@acme.dev", role: "admin" });
    });

    it("lets owners grant ownership but not admins", async () => {
      const owner = renderTenant();
      await openPeople(owner.user);
      await owner.user.click(screen.getAllByRole("button", { name: "Add member" })[0]!);
      await findDialog("Add member");
      expect(await optionLabels(owner.user, "Role")).toEqual(["Member", "Admin", "Owner"]);
      owner.unmount();

      const admin = renderTenant(makeSession({ tenant: { id: "t-1", slug: "acme", name: "Acme", role: "admin" } }));
      await openPeople(admin.user);
      await admin.user.click(screen.getAllByRole("button", { name: "Add member" })[0]!);
      await findDialog("Add member");
      expect(await optionLabels(admin.user, "Role")).toEqual(["Member", "Admin"]);
    });

    it("changes a member's role", async () => {
      const { user, fake } = renderTenant(makeSession(), { tenantMembers: async () => ({ members }) });
      await openPeople(user);
      await screen.findAllByText("Ada");
      await chooseRowAction(user, "ada@acme.dev", "Change role");
      const dialog = await findDialog("Change role");
      expect(within(dialog).getByText("Choose what Ada can do in this tenant.")).toBeTruthy();
      const save = within(dialog).getByRole("button", { name: "Save role" });
      expect(save.hasAttribute("disabled")).toBe(true);
      await chooseOption(user, "Role for ada@acme.dev", "Owner");
      await user.click(save);
      expect(fake.updateTenantMember).toHaveBeenCalledWith("u-ada", "owner");
    });

    it("blocks admins from changing an owner and from granting ownership", async () => {
      const session = makeSession({ tenant: { id: "t-1", slug: "acme", name: "Acme", role: "admin" } });
      const { user } = renderTenant(session, {
        tenantMembers: async () => ({
          members: [
            makeMember({ userId: "u-owner", email: "boss@acme.dev", role: "owner" }),
            makeMember({ userId: "u-ada", email: "ada@acme.dev", role: "member" }),
          ],
        }),
      });
      await openPeople(user);
      await screen.findAllByText("boss@acme.dev");
      await openRowMenu(user, "boss@acme.dev");
      expect(menuItemDisabled("Change role")).toBe(true);
      await user.keyboard("{Escape}");

      await chooseRowAction(user, "ada@acme.dev", "Change role");
      await findDialog("Change role");
      expect(await optionLabels(user, "Role for ada@acme.dev")).toEqual(["Member", "Admin"]);
    });

    it("cannot remove yourself", async () => {
      const { user } = renderTenant(makeSession(), { tenantMembers: async () => ({ members }) });
      await openPeople(user);
      expect((await screen.findAllByText("(you)")).length).toBeGreaterThan(0);
      await openRowMenu(user, "me@acme.dev");
      expect(menuItemDisabled("Remove")).toBe(true);
      await user.keyboard("{Escape}");
      await openRowMenu(user, "ada@acme.dev");
      expect(menuItemDisabled("Remove")).toBe(false);
    });

    it("warns that the member's API keys are revoked before removing", async () => {
      const { user, fake } = renderTenant(makeSession(), { tenantMembers: async () => ({ members }) });
      await openPeople(user);
      await screen.findAllByText("Ada");
      await chooseRowAction(user, "ada@acme.dev", "Remove");
      const dialog = await findDialog("Remove Ada?");
      expect(within(dialog).getByText(/the 3 API keys they created are revoked/)).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: "Remove member" }));
      await waitFor(() => expect(fake.removeTenantMember).toHaveBeenCalledWith("u-ada"));

      await chooseRowAction(user, "bob@acme.dev", "Remove");
      const single = await findDialog("Remove bob@acme.dev?");
      expect(within(single).getByText(/the API key they created is revoked/)).toBeTruthy();
    });
  });

  describe("invitations", () => {
    it("invites by email from a signed-in session", async () => {
      const { user, fake } = renderTenant();
      await openPeople(user);
      await user.click(screen.getAllByRole("button", { name: "Invite member" })[0]!);
      const dialog = await findDialog("Invite member");
      await user.type(within(dialog).getByLabelText(/Email/), "new@acme.dev");
      await user.click(within(dialog).getByRole("button", { name: "Send invite" }));
      expect(fake.inviteTenantMember).toHaveBeenCalledWith({ email: "new@acme.dev", role: "member" });
      await waitFor(() => expect(fake.tenantInvitations.mock.calls.length).toBeGreaterThan(1));
    });

    it("hides inviting for API-key sign-ins and explains why", async () => {
      const { user } = renderTenant(makeSession({ method: "api_key", token: "hub_test_token" }), {
        tenantInvitations: async () => ({ invitations: [makeInvitation()] }),
      });
      await openPeople(user);
      expect(screen.getByText(/Invitations are sent from a signed-in account/)).toBeTruthy();
      expect(count(screen.queryByRole("button", { name: "Invite member" }))).toBe(0);
      await screen.findAllByText("new@acme.dev");
      await openRowMenu(user, "new@acme.dev");
      expect(menuItemDisabled("Cancel invitation")).toBe(true);
    });

    it("cancels an invitation after confirming", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantInvitations: async () => ({ invitations: [makeInvitation()] }),
      });
      await openPeople(user);
      await screen.findAllByText("new@acme.dev");
      await chooseRowAction(user, "new@acme.dev", "Cancel invitation");
      const dialog = await findDialog("Cancel invitation?");
      expect(within(dialog).getByText(/The link sent to new@acme.dev stops working/)).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: "Cancel invitation" }));
      await waitFor(() => expect(fake.cancelTenantInvitation).toHaveBeenCalledWith("inv-1"));
    });
  });
});

describe("TenantSwitcher", () => {
  function renderSwitcher(
    session: AuthSession = makeSession(),
    overrides: Parameters<typeof fakeApi>[0] = {},
    onSwitch = mock(async (_slug: string) => {}),
  ) {
    const { fake, client } = fakeApi({
      tenants: async () => ({
        tenants: [makeTenant(), makeTenant({ id: "t-2", slug: "beta", name: "Beta" })],
      }),
      ...overrides,
    });
    const utils = renderPage(<TenantSwitcher client={client} onSwitch={onSwitch} session={session} />);
    return { ...utils, fake, onSwitch };
  }

  it("shows a fixed badge for API-key sessions and lists nothing", () => {
    const { fake } = renderSwitcher(makeSession({ method: "api_key", token: "hub_key" }));
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(count(screen.queryByRole("button", { name: "Tenant" }))).toBe(0);
    expect(fake.tenants).not.toHaveBeenCalled();
  });

  it("lists every tenant for platform admins", async () => {
    const { fake } = renderSwitcher(makeSession({ platformAdmin: true }));
    await waitFor(() => expect(fake.tenants).toHaveBeenCalledWith(true));
  });

  it("switches to another tenant", async () => {
    const { user, onSwitch, fake } = renderSwitcher();
    await waitFor(() => expect(fake.tenants).toHaveBeenCalledWith(false));
    expect(await optionLabels(user, "Tenant")).toEqual(["Acme", "Beta", "+ New tenant"]);
    await chooseOption(user, "Tenant", "Beta");
    expect(onSwitch).toHaveBeenCalledWith("beta");
  });

  it("keeps the current tenant in the list when the API does not return it", async () => {
    const { user, fake } = renderSwitcher(
      makeSession({ tenant: { id: "t-9", slug: "gone", name: "Gone", role: "member" as TenantRole } }),
    );
    await waitFor(() => expect(fake.tenants).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Tenant" }).textContent).toContain("Gone"));
    expect(await optionLabels(user, "Tenant")).toEqual(["Acme", "Beta", "Gone", "+ New tenant"]);
  });

  it("creates a tenant from + New tenant, then switches to it", async () => {
    const { user, fake, onSwitch } = renderSwitcher(makeSession(), {
      createTenant: async (input) => makeTenant({ id: "t-3", slug: "gamma", name: input.name }),
    });
    await waitFor(() => expect(fake.tenants).toHaveBeenCalled());
    await chooseOption(user, "Tenant", "+ New tenant");
    const dialog = await findDialog("New tenant");
    expect(onSwitch).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/Tenant name/), " Gamma ");
    await user.click(within(dialog).getByRole("button", { name: "Create tenant" }));
    expect(fake.createTenant).toHaveBeenCalledWith({ name: "Gamma" });
    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith("gamma"));
    expect(fake.tenants.mock.calls.length).toBeGreaterThan(1);
    await dialogsClosed();
  });

  it("shows a create error in the modal and does not switch", async () => {
    const { user, fake, onSwitch } = renderSwitcher(makeSession(), {
      createTenant: async () => {
        throw new Error("Slug already taken");
      },
    });
    await waitFor(() => expect(fake.tenants).toHaveBeenCalled());
    await chooseOption(user, "Tenant", "+ New tenant");
    const dialog = await findDialog("New tenant");
    await user.type(within(dialog).getByLabelText(/Tenant name/), "Acme{Enter}");
    expect(await within(dialog).findByText("Slug already taken")).toBeTruthy();
    expect(onSwitch).not.toHaveBeenCalled();
  });
});
