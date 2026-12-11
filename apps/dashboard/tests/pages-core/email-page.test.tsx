import { describe, expect, it } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthSession } from "@/api";
import { EmailPage } from "@/dashboard/email-page";
import {
  chooseOption,
  chooseRowAction,
  confirmWith,
  count,
  dialogsClosed,
  fakeApi,
  findDialog,
  makeDomain,
  makeProvider,
  makeSession,
  openRowMenu,
  renderPage,
} from "./helpers";

// Sender domains and email providers moved here from the Tenant page; these
// tests moved with them.

function renderEmail(session: AuthSession = makeSession(), overrides: Parameters<typeof fakeApi>[0] = {}) {
  const { fake, client } = fakeApi(overrides);
  const utils = renderPage(<EmailPage cacheKey="test" client={client} scope="all" session={session} />);
  return { ...utils, fake };
}

const memberSession = () => makeSession({ tenant: { id: "t-1", slug: "acme", name: "Acme", role: "member" } });

describe("EmailPage", () => {
  describe("layout", () => {
    it("explains how sending works and links to Email events", () => {
      renderEmail();
      expect(screen.getByText(/How sending works/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Email events" }).getAttribute("href")).toBe("#/emails");
    });

    it("puts the test send, recent emails, domains and providers on one page for admins", async () => {
      renderEmail();
      expect(screen.getByText("Send a test email")).toBeTruthy();
      expect(screen.getByText("Recent emails")).toBeTruthy();
      expect(await screen.findByText("Sender domains")).toBeTruthy();
      expect(screen.getByText("Email providers")).toBeTruthy();
    });

    it("keeps domains and providers from members", () => {
      const { fake } = renderEmail(memberSession());
      expect(screen.getByText("Sender domains and providers")).toBeTruthy();
      expect(screen.getByText(/Only tenant owners and admins/)).toBeTruthy();
      expect(count(screen.queryByRole("button", { name: "Add domain" }))).toBe(0);
      expect(fake.tenantDomains).not.toHaveBeenCalled();
    });

    it("asks for a tenant before domains and providers, but still offers the test send", () => {
      renderEmail(makeSession({ tenant: null }));
      expect(screen.getByText(/Sender domains and providers belong to a tenant/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Send test email" })).toBeTruthy();
    });

    it("says what to do when no emails were sent yet", async () => {
      renderEmail();
      expect(await screen.findByText(/No emails yet. Send a test email to check your setup/)).toBeTruthy();
    });
  });

  describe("domains", () => {
    it("adds a domain, then shows its DNS record with copy buttons", async () => {
      const { user, fake } = renderEmail();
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
      const { user, fake } = renderEmail(makeSession(), {
        addTenantDomain: async (domain) => makeDomain({ domain, status: "verified" }),
      });
      await user.click((await screen.findAllByRole("button", { name: "Add domain" }))[0]!);
      const addDialog = await findDialog("Add sender domain");
      await user.type(within(addDialog).getByLabelText(/Domain/), "acme.dev{Enter}");
      await waitFor(() => expect(fake.addTenantDomain).toHaveBeenCalledTimes(1));
      await dialogsClosed();
    });

    it("shows the add error inside the modal", async () => {
      const { user } = renderEmail(makeSession(), {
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
      const { user, fake } = renderEmail(makeSession(), {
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
      const { user } = renderEmail(makeSession(), {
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
      const { user, fake } = renderEmail(makeSession(), {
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
      const { user, fake } = renderEmail(makeSession(), {
        tenantDomains: async () => ({ domains: [makeDomain()] }),
      });
      await screen.findAllByText("acme.dev");
      await chooseRowAction(user, "acme.dev", "Verify");
      await waitFor(() => expect(fake.tenantDomains.mock.calls.length).toBeGreaterThan(1));
    });

    it("offers only Remove for a verified domain", async () => {
      const { user } = renderEmail(makeSession(), {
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
      const { user, fake } = renderEmail(makeSession(), {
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
      const { user, fake } = renderEmail();
      await screen.findByText("No email providers yet");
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
      const { user, fake } = renderEmail();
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
      const { user, fake } = renderEmail(makeSession(), {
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
      const { user, fake } = renderEmail(makeSession(), {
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
      const { user } = renderEmail(makeSession(), {
        tenantProviders: async () => ({ providers: [makeProvider()] }),
      });
      const [cell] = await screen.findAllByText("primary-smtp");
      await user.click(cell!);
      expect(await findDialog("Edit primary-smtp")).toBeTruthy();
    });

    it("disables and enables providers", async () => {
      const { user, fake } = renderEmail(makeSession(), {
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
      const { user, fake } = renderEmail(makeSession(), {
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
      renderEmail(makeSession(), {
        tenantProviders: async () => ({ providers: [makeProvider({ type: "resend", config: {} })] }),
      });
      expect((await screen.findAllByText("api.resend.com")).length).toBeGreaterThan(0);
    });
  });

});
