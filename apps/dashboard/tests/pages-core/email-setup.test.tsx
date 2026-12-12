import { describe, expect, it } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthSession, TenantProviderTestResult } from "@/api";
import { EmailPage } from "@/dashboard/email-page";
import { presetFields } from "@/dashboard/tenant-page";
import { EMAIL_PRESETS, matchPreset, presetById } from "@/lib/email-presets";
import {
  chooseOption,
  chooseRowAction,
  count,
  fakeApi,
  findDialog,
  makeProvider,
  makeSession,
  optionLabels,
  renderPage,
} from "./helpers";

function renderEmail(session: AuthSession = makeSession(), overrides: Parameters<typeof fakeApi>[0] = {}) {
  const { fake, client } = fakeApi(overrides);
  const utils = renderPage(<EmailPage cacheKey="test" client={client} scope="all" session={session} />);
  return { ...utils, fake };
}

async function openAdd(user: ReturnType<typeof renderEmail>["user"]) {
  await user.click((await screen.findAllByRole("button", { name: "Add provider" }))[0]!);
  return findDialog("Add email provider");
}

const failed: TenantProviderTestResult = {
  ok: false,
  error: "SES send failed (403): InvalidClientTokenId",
  retryable: false,
  provider: { id: "p-1", name: "primary-smtp", type: "smtp" },
  durationMs: 80,
};

describe("email presets", () => {
  it("lists every service once, with Custom SMTP last", () => {
    const ids = EMAIL_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.at(-1)).toBe("custom-smtp");
    for (const label of ["Amazon SES (API)", "SendGrid", "Mailgun", "Postmark", "Brevo", "Microsoft 365", "Zoho Mail"]) {
      expect(EMAIL_PRESETS.some((preset) => preset.label === label)).toBe(true);
    }
  });

  it("matches saved providers by type and host", () => {
    expect(matchPreset({ type: "smtp", config: { host: "smtp.sendgrid.net" } })?.id).toBe("sendgrid");
    expect(matchPreset({ type: "smtp", config: { host: "smtp.eu.mailgun.org" } })?.id).toBe("mailgun");
    expect(matchPreset({ type: "smtp", config: { host: "email-smtp.eu-west-1.amazonaws.com" } })?.id).toBe("ses-smtp");
    expect(matchPreset({ type: "ses", config: {} })?.id).toBe("ses-api");
    expect(matchPreset({ type: "smtp", config: { host: "mail.acme.dev" } })).toBeNull();
  });

  it("replaces a suggested name but keeps a typed one", () => {
    const sendgrid = presetById("sendgrid");
    expect(presetFields(sendgrid, { name: "", presetId: "custom-smtp" }).name).toBe("sendgrid");
    expect(presetFields(presetById("postmark"), { name: "sendgrid", presetId: "sendgrid" }).name).toBe("postmark");
    expect(presetFields(sendgrid, { name: "my-mailer", presetId: "custom-smtp" }).name).toBe("my-mailer");
  });

  it("fills the host from the chosen region", () => {
    expect(presetFields(presetById("ses-smtp"), { name: "", presetId: "custom-smtp" }, "eu-west-1")).toMatchObject({
      host: "email-smtp.eu-west-1.amazonaws.com",
      port: "587",
      tls: "starttls",
    });
  });
});

describe("Add provider with a service preset", () => {
  it("fills SendGrid's server and username, and keeps every field editable", async () => {
    const { user, fake } = renderEmail();
    const dialog = await openAdd(user);
    await chooseOption(user, "Service", "SendGrid");

    expect(within(dialog).getByText(/Mail Send permission/)).toBeTruthy();
    expect(within(dialog).getByText(/smtp\.sendgrid\.net, port 587, STARTTLS/)).toBeTruthy();
    expect(count(within(dialog).queryByLabelText(/SMTP host/))).toBe(0);
    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("sendgrid");
    const username = within(dialog).getByLabelText(/SMTP username/) as HTMLInputElement;
    expect(username.value).toBe("apikey");

    await user.click(within(dialog).getByRole("button", { name: "Change" }));
    const host = within(dialog).getByLabelText(/SMTP host/) as HTMLInputElement;
    expect(host.value).toBe("smtp.sendgrid.net");
    await user.clear(host);
    await user.type(host, "smtp2.sendgrid.net");
    await user.type(within(dialog).getByLabelText(/SendGrid API key/), "SG.key");
    await user.type(within(dialog).getByLabelText(/Default sender/), "noreply@acme.dev");
    await user.click(within(dialog).getByRole("button", { name: "Add provider" }));

    expect(fake.createTenantProvider).toHaveBeenCalledWith({
      name: "sendgrid",
      priority: 0,
      enabled: true,
      config: {
        defaultFrom: "noreply@acme.dev",
        host: "smtp2.sendgrid.net",
        port: 587,
        user: "apikey",
        tls: "starttls",
      },
      type: "smtp",
      secret: "SG.key",
    });
  });

  it("sets the Mailgun host from the region and keeps a typed name", async () => {
    const { user, fake } = renderEmail();
    const dialog = await openAdd(user);
    await user.type(within(dialog).getByLabelText(/^Name/), "mg");
    await chooseOption(user, "Service", "Mailgun");
    await chooseOption(user, "Mailgun region", "EU");
    expect(within(dialog).getByText(/smtp\.eu\.mailgun\.org/)).toBeTruthy();
    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("mg");
    await user.type(within(dialog).getByLabelText(/SMTP username/), "postmaster@mg.acme.dev");
    await user.type(within(dialog).getByLabelText(/SMTP password/), "pw");
    await user.click(within(dialog).getByRole("button", { name: "Add provider" }));
    expect(fake.createTenantProvider.mock.calls[0]![0]).toMatchObject({
      name: "mg",
      config: { host: "smtp.eu.mailgun.org", port: 587, user: "postmaster@mg.acme.dev", tls: "starttls" },
    });
  });

  it("groups the form into Service, Account, Sender and Delivery", async () => {
    const { user } = renderEmail();
    const dialog = await openAdd(user);
    for (const name of ["Service", "Account", "Sender", "Delivery"]) {
      expect(within(dialog).getByRole("region", { name })).toBeTruthy();
    }
  });

  it("shows stored values and the matched service when editing", async () => {
    const { user } = renderEmail(makeSession(), {
      tenantProviders: async () => ({
        providers: [makeProvider({ name: "sg", config: { host: "smtp.sendgrid.net", port: 2525, user: "apikey" } })],
      }),
    });
    expect((await screen.findAllByText("SendGrid")).length).toBeGreaterThan(0);
    await chooseRowAction(user, "sg", "Edit");
    const dialog = await findDialog("Edit sg");
    expect(within(dialog).getByText(/Service: SendGrid/)).toBeTruthy();
    expect((within(dialog).getByLabelText(/SMTP port/) as HTMLInputElement).value).toBe("2525");
    expect(count(within(dialog).queryByRole("button", { name: "Service" }))).toBe(0);
  });

  it("offers a test send right after adding a provider", async () => {
    const created = makeProvider({ id: "p-new", name: "sendgrid" });
    const { user, fake } = renderEmail(makeSession(), { createTenantProvider: async () => created });
    const dialog = await openAdd(user);
    await chooseOption(user, "Service", "SendGrid");
    await user.type(within(dialog).getByLabelText(/SendGrid API key/), "SG.key");
    await user.type(within(dialog).getByLabelText(/Default sender/), "noreply@acme.dev");
    await user.click(within(dialog).getByRole("button", { name: "Add provider" }));

    expect(await screen.findByText(/sendgrid was added/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Send a test email" }));
    const test = await findDialog("Send a test through sendgrid");
    await user.click(within(test).getByRole("button", { name: "Send test" }));
    expect(fake.testTenantProvider).toHaveBeenCalledWith("p-new", { to: "me@acme.dev" });
  });
});

describe("Send test row action", () => {
  it("prefills the signed-in user's email and shows the result in the modal", async () => {
    const { user, fake } = renderEmail(makeSession(), {
      tenantProviders: async () => ({ providers: [makeProvider()] }),
    });
    await screen.findAllByText("primary-smtp");
    await chooseRowAction(user, "primary-smtp", "Send test");
    const dialog = await findDialog("Send a test through primary-smtp");
    expect((within(dialog).getByLabelText(/Recipient/) as HTMLInputElement).value).toBe("me@acme.dev");
    await user.type(within(dialog).getByLabelText(/Subject/), "Hi");
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));

    expect(fake.testTenantProvider).toHaveBeenCalledWith("p-1", { to: "me@acme.dev", subject: "Hi" });
    expect(await within(dialog).findByText("Sent through primary-smtp")).toBeTruthy();
    expect(within(dialog).getByText("msg-1")).toBeTruthy();
    expect(within(dialog).getByText(/420 ms/)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Send again" })).toBeTruthy();
  });

  it("shows the provider's refusal in plain words", async () => {
    const { user } = renderEmail(makeSession(), {
      tenantProviders: async () => ({ providers: [makeProvider()] }),
      testTenantProvider: async () => failed,
    });
    await screen.findAllByText("primary-smtp");
    await chooseRowAction(user, "primary-smtp", "Send test");
    const dialog = await findDialog("Send a test through primary-smtp");
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));
    expect(await within(dialog).findByText("primary-smtp did not send the email")).toBeTruthy();
    expect(within(dialog).getByText(/InvalidClientTokenId/)).toBeTruthy();
    expect(within(dialog).getByText(/Check the settings of this provider/)).toBeTruthy();
  });

  it("explains that a disabled provider can be tested", async () => {
    const { user } = renderEmail(makeSession(), {
      tenantProviders: async () => ({ providers: [makeProvider({ enabled: false })] }),
    });
    await screen.findAllByText("primary-smtp");
    await chooseRowAction(user, "primary-smtp", "Send test");
    const dialog = await findDialog("Send a test through primary-smtp");
    expect(within(dialog).getByText(/works while the provider is disabled/)).toBeTruthy();
  });
});

describe("Send through on the test form", () => {
  const providers = [
    makeProvider(),
    makeProvider({ id: "p-2", name: "backup", type: "resend", config: {}, enabled: false }),
  ];

  it("lists automatic routing and each provider, marking disabled ones", async () => {
    const { user } = renderEmail(makeSession(), { tenantProviders: async () => ({ providers }) });
    await screen.findAllByText("primary-smtp");
    expect(await optionLabels(user, "Send through")).toEqual([
      "Automatic (normal routing)",
      "primary-smtp (SMTP)",
      "backup (Resend, disabled)",
    ]);
  });

  it("sends through the chosen provider right away and shows the result", async () => {
    const { user, fake } = renderEmail(makeSession(), { tenantProviders: async () => ({ providers }) });
    await screen.findAllByText("primary-smtp");
    await chooseOption(user, "Send through", "backup (Resend, disabled)");
    await user.type(screen.getByLabelText(/^Recipient/), "ops@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send test email" }));

    await waitFor(() => expect(fake.testTenantProvider).toHaveBeenCalledTimes(1));
    const [id, input] = fake.testTenantProvider.mock.calls[0]!;
    expect(id).toBe("p-2");
    expect(input).toMatchObject({ to: "ops@acme.dev", subject: "Rinci Hub test email" });
    expect(fake.sendEmail).not.toHaveBeenCalled();
    expect(await screen.findByText(/^Sent through/)).toBeTruthy();
  });

  it("shows a provider error inline", async () => {
    const { user } = renderEmail(makeSession(), {
      tenantProviders: async () => ({ providers }),
      testTenantProvider: async () => ({ ...failed, retryable: true, error: "Connection timeout" }),
    });
    await screen.findAllByText("primary-smtp");
    await chooseOption(user, "Send through", "primary-smtp (SMTP)");
    await user.type(screen.getByLabelText(/^Recipient/), "ops@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send test email" }));
    expect(await screen.findByText(/Connection timeout/)).toBeTruthy();
    expect(screen.getByText(/Try again in a minute/)).toBeTruthy();
  });

  it("queues through normal routing by default", async () => {
    const { user, fake } = renderEmail(makeSession(), { tenantProviders: async () => ({ providers }) });
    await screen.findAllByText("primary-smtp");
    await user.type(screen.getByLabelText(/^Recipient/), "ops@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send test email" }));
    await waitFor(() => expect(fake.sendEmail).toHaveBeenCalledTimes(1));
    expect(fake.testTenantProvider).not.toHaveBeenCalled();
    expect(await screen.findByText(/Queued em_1/)).toBeTruthy();
  });

  it("is not offered to members, who cannot list providers", () => {
    const { fake } = renderEmail(makeSession({ tenant: { id: "t-1", slug: "acme", name: "Acme", role: "member" } }));
    expect(count(screen.queryByRole("button", { name: "Send through" }))).toBe(0);
    expect(fake.tenantProviders).not.toHaveBeenCalled();
  });
});
