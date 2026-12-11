import { describe, expect, it, mock } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthSession, TenantRole } from "@/api";
import { TenantPage, TenantSwitcher } from "@/dashboard/tenant-page";
import {
  chooseOption,
  chooseRowAction,
  confirmWith,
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

async function openPeople(user: ReturnType<typeof renderPage>["user"]) {
  await user.click(screen.getByRole("tab", { name: "People" }));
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

    it("opens the People tab from the team step", async () => {
      const { user } = renderTenant();
      await screen.findByText("3 steps left");
      await user.click(stepButton("Invite your team"));
      expect(screen.getByRole("tab", { name: "People" }).getAttribute("aria-selected")).toBe("true");
      expect(await screen.findByText("Members")).toBeTruthy();
    });
  });

  describe("tabs", () => {
    it("shows Sending first and switches to People", async () => {
      const { user } = renderTenant();
      expect(screen.getByRole("tab", { name: "Sending" }).getAttribute("aria-selected")).toBe("true");
      expect(screen.getByText("Sender domains")).toBeTruthy();
      expect(screen.getByText("Email providers")).toBeTruthy();
      expect(count(screen.queryByText("Invitations"))).toBe(0);

      await openPeople(user);
      expect(screen.getByRole("tab", { name: "Sending" }).getAttribute("aria-selected")).toBe("false");
      expect(screen.getByText("Invitations")).toBeTruthy();
      expect(count(screen.queryByText("Sender domains"))).toBe(0);
    });
  });

  describe("domains", () => {
    it("adds a domain, then shows its DNS record with copy buttons", async () => {
      const { user, fake } = renderTenant();
      await screen.findByText("No domains yet");
      await user.click(screen.getAllByRole("button", { name: "Add domain" })[0]!);
      const addDialog = await findDialog("Add sender domain");
      const submit = within(addDialog).getByRole("button", { name: "Add domain" });
      expect(submit.hasAttribute("disabled")).toBe(true);
      await user.type(within(addDialog).getByLabelText(/Domain/), "  acme.dev ");
      await user.click(submit);

      expect(fake.addTenantDomain).toHaveBeenCalledWith("acme.dev");
      const dns = await findDialog("DNS record");
      expect(within(dns).getByText(/Add this TXT record at the DNS host for acme.dev/)).toBeTruthy();
      expect(within(dns).getByText("_hub.acme.dev")).toBeTruthy();
      expect(within(dns).getByText("hub-verify=abc123")).toBeTruthy();

      await user.click(within(dns).getByRole("button", { name: "Copy value" }));
      expect(await navigator.clipboard.readText()).toBe("hub-verify=abc123");
      expect(within(dns).getByRole("button", { name: "Copied" })).toBeTruthy();
      await user.click(within(dns).getByRole("button", { name: "Copy name" }));
      expect(await navigator.clipboard.readText()).toBe("_hub.acme.dev");
      expect(within(dns).getByRole("button", { name: "Copy type" })).toBeTruthy();
    });

    it("does not open the DNS record when the added domain is already verified", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        addTenantDomain: async (domain) => makeDomain({ domain, status: "verified" }),
      });
      await user.click((await screen.findAllByRole("button", { name: "Add domain" }))[0]!);
      const addDialog = await findDialog("Add sender domain");
      await user.type(within(addDialog).getByLabelText(/Domain/), "acme.dev{Enter}");
      await waitFor(() => expect(fake.addTenantDomain).toHaveBeenCalledTimes(1));
      await dialogsClosed();
    });

    it("shows the add error inside the modal", async () => {
      const { user } = renderTenant(makeSession(), {
        addTenantDomain: async () => {
          throw new Error("Domain already added");
        },
      });
      await user.click((await screen.findAllByRole("button", { name: "Add domain" }))[0]!);
      const addDialog = await findDialog("Add sender domain");
      await user.type(within(addDialog).getByLabelText(/Domain/), "acme.dev{Enter}");
      expect(await within(addDialog).findByText("Domain already added")).toBeTruthy();
    });

    it("verifies from the DNS record modal and closes it", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantDomains: async () => ({ domains: [makeDomain()] }),
      });
      await user.click((await screen.findAllByRole("button", { name: "Show record" }))[0]!);
      const dns = await findDialog("DNS record");
      await user.click(within(dns).getByRole("button", { name: "Verify now" }));
      expect(fake.verifyTenantDomain).toHaveBeenCalledWith("d-1");
      await dialogsClosed("DNS record");
      // The list is refetched after verifying.
      await waitFor(() => expect(fake.tenantDomains.mock.calls.length).toBeGreaterThan(1));
    });

    it("keeps the DNS modal open with the error when verification fails", async () => {
      const { user } = renderTenant(makeSession(), {
        tenantDomains: async () => ({ domains: [makeDomain()] }),
        verifyTenantDomain: async () => {
          throw new Error("TXT record not found");
        },
      });
      await user.click((await screen.findAllByRole("button", { name: "Show record" }))[0]!);
      const dns = await findDialog("DNS record");
      await user.click(within(dns).getByRole("button", { name: "Verify now" }));
      expect(await within(dns).findByText("TXT record not found")).toBeTruthy();
    });

    it("verifies from the row menu and shows a failure above the list", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantDomains: async () => ({ domains: [makeDomain()] }),
        verifyTenantDomain: async () => {
          throw new Error("Still waiting for DNS");
        },
      });
      await screen.findAllByText("acme.dev");
      await chooseRowAction(user, "acme.dev", "Verify");
      expect(fake.verifyTenantDomain).toHaveBeenCalledWith("d-1");
      expect(await screen.findByText("Still waiting for DNS")).toBeTruthy();
    });

    it("verifies from the row menu and refreshes the list", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantDomains: async () => ({ domains: [makeDomain()] }),
      });
      await screen.findAllByText("acme.dev");
      await chooseRowAction(user, "acme.dev", "Verify");
      await waitFor(() => expect(fake.tenantDomains.mock.calls.length).toBeGreaterThan(1));
    });

    it("offers only Remove for a verified domain", async () => {
      const { user } = renderTenant(makeSession(), {
        tenantDomains: async () => ({ domains: [makeDomain({ status: "verified", verifiedAt: "2026-12-01T10:00:00Z" })] }),
      });
      await screen.findAllByText("acme.dev");
      expect(screen.getAllByText("Verified").length).toBeGreaterThan(0);
      await openRowMenu(user, "acme.dev");
      expect(count(screen.queryByRole("menuitem", { name: "Verify" }))).toBe(0);
      expect(count(screen.queryByRole("menuitem", { name: "Show DNS record" }))).toBe(0);
      expect(screen.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
    });

    it("removes a domain only after confirming", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantDomains: async () => ({ domains: [makeDomain()] }),
      });
      await screen.findAllByText("acme.dev");

      await chooseRowAction(user, "acme.dev", "Remove");
      await confirmWith(user, "Remove acme.dev?", "Cancel");
      expect(fake.removeTenantDomain).not.toHaveBeenCalled();

      await chooseRowAction(user, "acme.dev", "Remove");
      const dialog = await findDialog("Remove acme.dev?");
      expect(within(dialog).getByText(/rejected until you add and verify it again/)).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: "Remove domain" }));
      await waitFor(() => expect(fake.removeTenantDomain).toHaveBeenCalledWith("d-1"));
    });
  });

  describe("email providers", () => {
    it("adds a Resend provider without SMTP fields", async () => {
      const { user, fake } = renderTenant();
      await screen.findByText("No providers");
      await user.click(screen.getAllByRole("button", { name: "Add provider" })[0]!);
      const dialog = await findDialog("Add email provider");
      expect(within(dialog).getByLabelText(/SMTP host/)).toBeTruthy();
      expect(within(dialog).getByLabelText(/SMTP password/)).toBeTruthy();

      await chooseOption(user, "Provider type", "Resend");
      expect(count(within(dialog).queryByLabelText(/SMTP host/))).toBe(0);
      expect(count(within(dialog).queryByLabelText(/SMTP port/))).toBe(0);
      expect(count(within(dialog).queryByLabelText(/SMTP username/))).toBe(0);

      const submit = within(dialog).getByRole("button", { name: "Add provider" });
      await user.type(within(dialog).getByLabelText(/^Name/), "resend-main");
      expect(submit.hasAttribute("disabled")).toBe(true);
      await user.type(within(dialog).getByLabelText(/Resend API key/), "re_secret");
      await user.click(submit);

      expect(fake.createTenantProvider).toHaveBeenCalledWith({
        name: "resend-main",
        priority: 0,
        enabled: true,
        config: {},
        type: "resend",
        secret: "re_secret",
      });
      await dialogsClosed();
    });

    it("adds an SMTP provider with its connection settings", async () => {
      const { user, fake } = renderTenant();
      await user.click((await screen.findAllByRole("button", { name: "Add provider" }))[0]!);
      const dialog = await findDialog("Add email provider");
      await user.type(within(dialog).getByLabelText(/^Name/), "smtp-1");
      await user.type(within(dialog).getByLabelText(/SMTP host/), "smtp.acme.dev");
      await user.type(within(dialog).getByLabelText(/SMTP username/), "mailer");
      await user.type(within(dialog).getByLabelText(/SMTP password/), "pw");
      await user.click(within(dialog).getByRole("checkbox"));
      await user.click(within(dialog).getByRole("button", { name: "Add provider" }));
      expect(fake.createTenantProvider).toHaveBeenCalledWith({
        name: "smtp-1",
        priority: 0,
        enabled: false,
        config: { host: "smtp.acme.dev", port: 587, user: "mailer" },
        type: "smtp",
        secret: "pw",
      });
    });

    it("edits a provider with the type locked and leaves out an empty secret", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantProviders: async () => ({ providers: [makeProvider()] }),
      });
      await screen.findAllByText("primary-smtp");
      await chooseRowAction(user, "primary-smtp", "Edit");
      const dialog = await findDialog("Edit primary-smtp");
      expect(within(dialog).getByText("The type cannot be changed.")).toBeTruthy();
      const typeSelect = within(dialog).getByRole("button", { name: "Provider type" });
      expect(typeSelect.hasAttribute("disabled") || typeSelect.getAttribute("aria-disabled") === "true").toBe(true);
      expect((within(dialog).getByLabelText(/SMTP host/) as HTMLInputElement).value).toBe("smtp.acme.dev");
      expect(within(dialog).getByLabelText(/New smtp password/)).toBeTruthy();

      const name = within(dialog).getByLabelText(/^Name/);
      await user.clear(name);
      await user.type(name, "renamed");
      await user.click(within(dialog).getByRole("button", { name: "Save changes" }));

      expect(fake.updateTenantProvider).toHaveBeenCalledTimes(1);
      const [id, input] = fake.updateTenantProvider.mock.calls[0]!;
      expect(id).toBe("p-1");
      expect(input).toEqual({
        name: "renamed",
        priority: 0,
        enabled: true,
        config: { host: "smtp.acme.dev", port: 587, user: "mailer" },
      });
      expect("secret" in input).toBe(false);
    });

    it("sends a new secret when one is typed while editing", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantProviders: async () => ({ providers: [makeProvider({ hasSecret: false })] }),
      });
      await screen.findAllByText("primary-smtp");
      await chooseRowAction(user, "primary-smtp", "Edit");
      const dialog = await findDialog("Edit primary-smtp");
      expect(within(dialog).getByText(/None is stored yet/)).toBeTruthy();
      await user.type(within(dialog).getByLabelText(/New smtp password/), "newpw");
      await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
      expect(fake.updateTenantProvider.mock.calls[0]![1]).toMatchObject({ secret: "newpw" });
    });

    it("opens the editor when a row is clicked", async () => {
      const { user } = renderTenant(makeSession(), {
        tenantProviders: async () => ({ providers: [makeProvider()] }),
      });
      const [cell] = await screen.findAllByText("primary-smtp");
      await user.click(cell!);
      expect(await findDialog("Edit primary-smtp")).toBeTruthy();
    });

    it("disables and enables providers", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantProviders: async () => ({
          providers: [makeProvider(), makeProvider({ id: "p-2", name: "backup", enabled: false })],
        }),
      });
      await screen.findAllByText("primary-smtp");
      await chooseRowAction(user, "primary-smtp", "Disable");
      expect(fake.updateTenantProvider).toHaveBeenCalledWith("p-1", { enabled: false });
      await chooseRowAction(user, "backup", "Enable");
      expect(fake.updateTenantProvider).toHaveBeenCalledWith("p-2", { enabled: true });
    });

    it("deletes a provider after confirming", async () => {
      const { user, fake } = renderTenant(makeSession(), {
        tenantProviders: async () => ({ providers: [makeProvider()] }),
      });
      await screen.findAllByText("primary-smtp");
      await chooseRowAction(user, "primary-smtp", "Delete");
      const dialog = await findDialog("Delete primary-smtp?");
      expect(within(dialog).getByText(/stored secret is deleted too/)).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: "Delete provider" }));
      await waitFor(() => expect(fake.removeTenantProvider).toHaveBeenCalledWith("p-1"));
    });

    it("shows the Resend target for Resend rows", async () => {
      renderTenant(makeSession(), {
        tenantProviders: async () => ({ providers: [makeProvider({ type: "resend", config: {} })] }),
      });
      expect((await screen.findAllByText("api.resend.com")).length).toBeGreaterThan(0);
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
