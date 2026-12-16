import { beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { EmailTemplate, LibraryTemplate, RenderedTemplate, TemplateFolder, TemplatePreviewInput } from "@/api";
import { TemplatesPage } from "@/dashboard/templates-page";
import {
  ALL_TEMPLATES,
  UNFILED_TEMPLATES,
  filterTemplates,
  sampleValues,
  slugFromName,
  templateCurl,
  undeclaredVariables,
} from "@/lib/email-templates";
import {
  adminSession,
  apiKeySession,
  expectAbsent,
  fakeClient,
  findDialog,
  findTable,
  memberSession,
  noTenantSession,
  pickOption,
  pickRowAction,
  quietQueryErrors,
  renderPage,
  rowTexts,
  table,
  waitForNoDialog,
  type FakeClient,
} from "./render-page";

setDefaultTimeout(30_000);
quietQueryErrors();

function template(overrides: Partial<EmailTemplate> = {}): EmailTemplate {
  return {
    id: "tpl-1",
    folderId: null,
    slug: "welcome",
    name: "Welcome",
    description: "Greets new users",
    subject: "Welcome {{ name }}",
    html: "<p>Hi {{ name }}</p>",
    text: null,
    variables: [
      { name: "name", required: true, sample: "Ada" },
      { name: "user.plan", required: false, sample: "Pro" },
    ],
    version: 3,
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-02-03T00:00:00Z",
    updatedBy: null,
    ...overrides,
  };
}

const library: LibraryTemplate[] = [
  {
    key: "welcome",
    name: "Welcome",
    description: "Greets a new user after sign-up.",
    subject: "Welcome",
    html: "<p>x</p>",
    text: "x",
    variables: [],
  },
  {
    key: "receipt",
    name: "Receipt",
    description: "A payment receipt.",
    subject: "Receipt",
    html: "<p>x</p>",
    text: "x",
    variables: [],
  },
];

function rendered(overrides: Partial<RenderedTemplate> = {}): RenderedTemplate {
  return { subject: "Welcome Ada", html: "<p>Hi Ada</p>", text: "Hi Ada", missing: [], ...overrides };
}

function folder(overrides: Partial<TemplateFolder> = {}): TemplateFolder {
  return {
    id: "fld-1",
    name: "Onboarding",
    templateCount: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const LIST = "Email templates";
let fake: FakeClient;

beforeEach(() => {
  fake = fakeClient();
  fake.mocks.emailTemplates.mockResolvedValue({ templates: [template()] });
  fake.mocks.previewEmailTemplate.mockResolvedValue(rendered());
  fake.mocks.templateLibrary.mockResolvedValue({ templates: library });
  fake.mocks.tenantProviders.mockResolvedValue({ providers: [] });
  fake.mocks.templateFolders.mockResolvedValue({ folders: [] });
});

function renderTemplates(session = adminSession()) {
  return renderPage(<TemplatesPage cacheKey="test" client={fake.client} session={session} />);
}

async function setText(user: ReturnType<typeof renderPage>["user"], element: HTMLElement, text: string) {
  await user.clear(element);
  await user.click(element);
  if (text) await user.paste(text);
}

async function openEditor(user: ReturnType<typeof renderPage>["user"], action = "Edit") {
  await findTable(LIST);
  await pickRowAction(user, LIST, "Welcome", action);
  return screen.findByRole("heading", { name: action === "Edit" ? "Edit Welcome" : "Welcome" });
}

function lastPreview(): TemplatePreviewInput {
  const calls = fake.mocks.previewEmailTemplate.mock.calls;
  return calls[calls.length - 1]![0];
}

describe("TemplatesPage: list", () => {
  it("asks for a tenant when none is selected", () => {
    renderTemplates(noTenantSession());
    expect(screen.getByText("Select or create a tenant first.")).toBeTruthy();
    expect(fake.mocks.emailTemplates).not.toHaveBeenCalled();
  });

  it("lists name, slug, variable count and version", async () => {
    renderTemplates();
    await findTable(LIST);
    const [row] = rowTexts(LIST);
    expect(row).toContain("Welcome");
    expect(row).toContain("Greets new users");
    expect(row).toContain("welcome");
    expect(row).toContain("2");
    expect(row).toContain("v3");
  });

  it("gives an admin Edit, Duplicate, Send test and Delete", async () => {
    const { user } = renderTemplates();
    await findTable(LIST);
    expect(screen.getByRole("button", { name: "New template" })).toBeTruthy();
    await user.click(within(table(LIST)).getByRole("button", { name: "Actions for Welcome" }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["Edit", "Duplicate", "Send test", "Delete"]);
  });

  it("gives a member only View, opening a read-only editor that still previews", async () => {
    const { user } = renderTemplates(memberSession());
    await findTable(LIST);
    expectAbsent(screen.queryByRole("button", { name: "New template" }));
    await user.click(within(table(LIST)).getByRole("button", { name: "Actions for Welcome" }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["View"]);
    await user.click(screen.getByRole("menuitem", { name: "View" }));
    await screen.findByRole("heading", { name: "Welcome" });
    expect(screen.getByText("Only tenant admins can edit templates. You can view and preview them.")).toBeTruthy();
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/^HTML/) as HTMLTextAreaElement).disabled).toBe(true);
    expectAbsent(screen.queryByRole("button", { name: "Save changes" }));
    expectAbsent(screen.queryByRole("button", { name: "Add variable" }));
    await waitFor(() => expect(fake.mocks.previewEmailTemplate).toHaveBeenCalled());
  });

  it("offers Send test to an API key with emails:send", async () => {
    const { user } = renderTemplates(apiKeySession(["emails:send"]));
    await findTable(LIST);
    await user.click(within(table(LIST)).getByRole("button", { name: "Actions for Welcome" }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["View", "Send test"]);
  });

  it("duplicates and deletes after confirming", async () => {
    fake.mocks.duplicateEmailTemplate.mockResolvedValue(template({ id: "tpl-2", slug: "welcome-copy" }));
    fake.mocks.removeEmailTemplate.mockResolvedValue({ deleted: true });
    const { user } = renderTemplates();
    await findTable(LIST);
    await pickRowAction(user, LIST, "Welcome", "Duplicate");
    await waitFor(() => expect(fake.mocks.duplicateEmailTemplate).toHaveBeenCalledWith("tpl-1"));

    await pickRowAction(user, LIST, "Welcome", "Delete");
    const dialog = await findDialog("Delete Welcome?");
    await user.click(within(dialog).getByRole("button", { name: "Delete template" }));
    await waitFor(() => expect(fake.mocks.removeEmailTemplate).toHaveBeenCalledWith("tpl-1"));
  });
});

describe("TemplatesPage: folders", () => {
  const nav = () => screen.getByRole("navigation", { name: "Template folders" });

  beforeEach(() => {
    fake.mocks.emailTemplates.mockResolvedValue({
      templates: [
        template(),
        template({ id: "tpl-2", slug: "receipt", name: "Receipt", description: "Payment", folderId: "fld-2" }),
        template({ id: "tpl-3", slug: "reset", name: "Password reset", description: null, folderId: "fld-1" }),
      ],
    });
    fake.mocks.templateFolders.mockResolvedValue({
      folders: [folder(), folder({ id: "fld-2", name: "Billing" })],
    });
  });

  it("lists folders with counts and filters the table by folder and search", async () => {
    const { user } = renderTemplates();
    await findTable(LIST);
    await within(nav()).findByRole("button", { name: /Billing/ });
    const labels = within(nav())
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(labels).toEqual(["All templates3", "No folder1", "Onboarding1", "Billing1"]);
    expect(rowTexts(LIST)).toHaveLength(3);

    await user.click(within(nav()).getByRole("button", { name: /Onboarding/ }));
    expect(within(nav()).getByRole("button", { name: /Onboarding/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("folder-heading").textContent).toBe("Onboarding1");
    expect(rowTexts(LIST).join()).toContain("Password reset");
    expect(rowTexts(LIST)).toHaveLength(1);

    await user.click(within(nav()).getByRole("button", { name: /No folder/ }));
    expect(rowTexts(LIST)[0]).toContain("Welcome");

    await user.click(within(nav()).getByRole("button", { name: /All templates/ }));
    await user.type(screen.getByRole("searchbox", { name: "Search templates" }), "pay");
    expect(rowTexts(LIST)).toHaveLength(1);
    expect(rowTexts(LIST)[0]).toContain("Receipt");
    await user.type(screen.getByRole("searchbox", { name: "Search templates" }), "zzz");
    expect(await screen.findByText("No matching templates")).toBeTruthy();
  });

  it("creates a folder and opens it", async () => {
    fake.mocks.createTemplateFolder.mockResolvedValue(folder({ id: "fld-3", name: "Alerts", templateCount: 0 }));
    const { user } = renderTemplates();
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "New folder" }));
    const dialog = await findDialog("New folder");
    await user.type(within(dialog).getByLabelText(/^Name/), "  Alerts ");
    fake.mocks.templateFolders.mockResolvedValue({ folders: [folder(), folder({ id: "fld-3", name: "Alerts" })] });
    await user.click(within(dialog).getByRole("button", { name: "Create folder" }));
    await waitFor(() => expect(fake.mocks.createTemplateFolder).toHaveBeenCalledWith("Alerts"));
    await waitForNoDialog();
    await waitFor(() => expect(screen.getByTestId("folder-heading").textContent).toBe("Alerts0"));
    expect(await screen.findByText("This folder is empty")).toBeTruthy();
  });

  it("moves a template to another folder", async () => {
    fake.mocks.moveEmailTemplate.mockResolvedValue(template({ folderId: "fld-2" }));
    const { user } = renderTemplates();
    await findTable(LIST);
    await pickRowAction(user, LIST, "Welcome", "Move to folder");
    const dialog = await findDialog("Move Welcome");
    const submit = within(dialog).getByRole("button", { name: "Move" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await pickOption(user, "Folder", "Billing", dialog);
    await user.click(submit);
    await waitFor(() => expect(fake.mocks.moveEmailTemplate).toHaveBeenCalledWith("tpl-1", "fld-2"));
    await waitForNoDialog();
  });

  it("renames and deletes the open folder, keeping its templates", async () => {
    fake.mocks.renameTemplateFolder.mockResolvedValue(folder({ name: "Welcome flow" }));
    fake.mocks.removeTemplateFolder.mockResolvedValue({ deleted: true });
    const { user } = renderTemplates();
    await findTable(LIST);
    await user.click(await within(nav()).findByRole("button", { name: /Onboarding/ }));
    await user.click(screen.getByRole("button", { name: "Actions for folder Onboarding" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename folder" }));
    const rename = await findDialog("Rename Onboarding");
    const name = within(rename).getByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, "Welcome flow");
    await user.click(within(rename).getByRole("button", { name: "Rename folder" }));
    await waitFor(() => expect(fake.mocks.renameTemplateFolder).toHaveBeenCalledWith("fld-1", "Welcome flow"));
    await waitForNoDialog();

    await user.click(screen.getByRole("button", { name: "Actions for folder Onboarding" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete folder" }));
    const confirmDialog = await findDialog("Delete the folder Onboarding?");
    expect(within(confirmDialog).getByText(/Its template is kept and moved to No folder/)).toBeTruthy();
    await user.click(within(confirmDialog).getByRole("button", { name: "Delete folder" }));
    await waitFor(() => expect(fake.mocks.removeTemplateFolder).toHaveBeenCalledWith("fld-1"));
    await waitFor(() => expect(screen.getByTestId("folder-heading").textContent).toContain("All templates"));
  });

  it("puts a library copy and a new blank template in the open folder", async () => {
    fake.mocks.copyLibraryTemplate.mockResolvedValue(template({ id: "tpl-9", slug: "receipt-2", name: "Receipt" }));
    fake.mocks.moveEmailTemplate.mockResolvedValue(template({ id: "tpl-9", slug: "receipt-2", name: "Receipt", folderId: "fld-2" }));
    const { user } = renderTemplates();
    await findTable(LIST);
    await user.click(await within(nav()).findByRole("button", { name: /Billing/ }));
    await user.click(screen.getByRole("button", { name: "New template" }));
    let dialog = await findDialog("New template");
    await user.click(await within(dialog).findByRole("radio", { name: /Receipt/ }));
    await user.click(within(dialog).getByRole("button", { name: "Copy template" }));
    await waitFor(() => expect(fake.mocks.moveEmailTemplate).toHaveBeenCalledWith("tpl-9", "fld-2"));
    await screen.findByRole("heading", { name: "Edit Receipt" });

    await user.click(screen.getAllByRole("button", { name: /All templates/ })[0]!);
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "New template" }));
    dialog = await findDialog("New template");
    await user.click(within(dialog).getByRole("radio", { name: "Blank" }));
    await user.click(within(dialog).getByRole("button", { name: "Start blank" }));
    await screen.findByRole("heading", { name: "New template" });
    expect(screen.getByRole("button", { name: /^Folder/ }).textContent).toContain("Billing");
  });

  it("hides folder management from members", async () => {
    renderTemplates(memberSession());
    await findTable(LIST);
    await within(nav()).findByRole("button", { name: /Billing/ });
    expectAbsent(screen.queryByRole("button", { name: "New folder" }));
    await within(nav())
      .findByRole("button", { name: /Onboarding/ })
      .then((button) => button.click());
    await waitFor(() => expect(screen.getByTestId("folder-heading").textContent).toBe("Onboarding1"));
    expectAbsent(screen.queryByRole("button", { name: /^Actions for folder/ }));
  });
});

describe("TemplatesPage: new template", () => {
  it("copies a library template and opens it in the editor", async () => {
    fake.mocks.emailTemplates.mockResolvedValue({ templates: [] });
    fake.mocks.copyLibraryTemplate.mockResolvedValue(template({ id: "tpl-9", slug: "receipt", name: "Receipt" }));
    const { user } = renderTemplates();
    expect(await screen.findByText("No templates yet")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "New template" })[0]!);
    const dialog = await findDialog("New template");
    expect(await within(dialog).findByText("A payment receipt.")).toBeTruthy();
    const submit = within(dialog).getByRole("button", { name: "Copy template" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.click(within(dialog).getByRole("radio", { name: /Receipt/ }));
    await user.click(submit);
    await waitFor(() => expect(fake.mocks.copyLibraryTemplate).toHaveBeenCalledWith("receipt"));
    await waitForNoDialog();
    expect(await screen.findByRole("heading", { name: "Edit Receipt" })).toBeTruthy();
  });

  it("starts a blank template whose slug follows the name, and creates it", async () => {
    fake.mocks.createEmailTemplate.mockResolvedValue(template({ id: "tpl-5", slug: "order-shipped", name: "Order shipped", version: 1 }));
    const { user } = renderTemplates();
    await findTable(LIST);
    await user.click(screen.getByRole("button", { name: "New template" }));
    const dialog = await findDialog("New template");
    await user.click(within(dialog).getByRole("radio", { name: "Blank" }));
    await user.click(within(dialog).getByRole("button", { name: "Start blank" }));
    await screen.findByRole("heading", { name: "New template" });

    await user.type(screen.getByLabelText(/^Name/), "Order shipped");
    expect((screen.getByLabelText(/^Slug/) as HTMLInputElement).value).toBe("order-shipped");
    await user.click(screen.getByRole("button", { name: "Create template" }));
    await waitFor(() => expect(fake.mocks.createEmailTemplate).toHaveBeenCalled());
    const input = fake.mocks.createEmailTemplate.mock.calls[0]![0];
    expect(input).toMatchObject({ slug: "order-shipped", name: "Order shipped", text: null, variables: [{ name: "name", required: true, sample: "Ada" }] });
    expect(await screen.findByRole("heading", { name: "Edit Order shipped" })).toBeTruthy();
  });
});

describe("TemplatesPage: editor", () => {
  it("previews through the API with the samples, debounced", async () => {
    const { user } = renderTemplates();
    await openEditor(user);
    await waitFor(() => expect(fake.mocks.previewEmailTemplate).toHaveBeenCalledTimes(1));
    expect(lastPreview()).toMatchObject({ subject: "Welcome {{ name }}", html: "<p>Hi {{ name }}</p>", text: null });
    expect(await screen.findByTestId("preview-subject")).toBeTruthy();
    const frame = screen.getByTitle("Email preview") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toBe("<p>Hi Ada</p>");

    const subject = screen.getByLabelText(/^Subject/);
    await user.type(subject, " now");
    await waitFor(() => expect(lastPreview().subject).toBe("Welcome {{ name }} now"));
    // One call for the first render and one after typing stopped, not one per key.
    expect(fake.mocks.previewEmailTemplate.mock.calls.length).toBeLessThanOrEqual(3);

    await user.click(screen.getByRole("radio", { name: "Text" }));
    expect(await screen.findByText("Hi Ada")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Mobile" }));
    expect(screen.getByRole("radio", { name: "Mobile" }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows missing required variables from the preview", async () => {
    fake.mocks.previewEmailTemplate.mockResolvedValue(rendered({ missing: ["name"] }));
    const { user } = renderTemplates();
    await openEditor(user);
    expect(await screen.findByText(/Missing required variables: name\./)).toBeTruthy();
  });

  it("edits variables and saves them", async () => {
    fake.mocks.updateEmailTemplate.mockImplementation(async (_id, input) => template({ ...input, version: 4 } as Partial<EmailTemplate>));
    const { user } = renderTemplates();
    await openEditor(user);
    await user.click(screen.getByRole("button", { name: "Remove variable 2" }));
    await user.click(screen.getByRole("button", { name: "Add variable" }));
    await user.type(screen.getByLabelText("Variable 2 name"), "code");
    await user.type(screen.getByLabelText("Variable 2 sample"), "1234");
    await user.click(screen.getByLabelText("Variable 2 required"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(fake.mocks.updateEmailTemplate).toHaveBeenCalled());
    const [id, input] = fake.mocks.updateEmailTemplate.mock.calls[0]!;
    expect(id).toBe("tpl-1");
    expect(input.variables).toEqual([
      { name: "name", required: true, sample: "Ada" },
      { name: "code", required: true, sample: "1234" },
    ]);
    await waitFor(() => expect(lastPreview().variables).toContainEqual({ name: "code", required: true, sample: "1234" }));
  });

  it("offers to declare variables the content uses", async () => {
    const { user } = renderTemplates();
    await openEditor(user);
    await setText(user, screen.getByLabelText(/^HTML/), "<p>{{ name }} {{ order.id }} {{ tenant.name }}</p>");
    expect(await screen.findByText("Used but not declared: order.id.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Declare them" }));
    expect((screen.getByLabelText("Variable 3 name") as HTMLInputElement).value).toBe("order.id");
  });

  it("generates the text version from the HTML", async () => {
    const { user } = renderTemplates();
    await openEditor(user);
    fake.mocks.previewEmailTemplate.mockResolvedValue(rendered({ text: "Hi Ada (derived)" }));
    await user.click(screen.getByRole("button", { name: "Generate from HTML" }));
    await waitFor(() => expect((screen.getByLabelText(/^Plain text/) as HTMLTextAreaElement).value).toBe("Hi Ada (derived)"));
  });

  it("shows the API call with the slug and the sample values", async () => {
    const { user } = renderTemplates();
    await openEditor(user);
    const snippet = screen.getByText(/curl -X POST/);
    expect(snippet.textContent).toContain('"id": "welcome"');
    expect(snippet.textContent).toContain('"name": "Ada"');
    expect(snippet.textContent).toContain('"plan": "Pro"');
  });

  it("shows a save error and goes back to the list", async () => {
    fake.mocks.updateEmailTemplate.mockRejectedValue(new Error("A template with the slug \"x\" already exists"));
    const { user } = renderTemplates();
    await openEditor(user);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText('A template with the slug "x" already exists')).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "All templates" }));
    await findTable(LIST);
  });
});

describe("TemplatesPage: send test", () => {
  it("queues through POST /api/emails with the template and the sample values", async () => {
    fake.mocks.sendEmail.mockResolvedValue({ id: "email_1", queued: true });
    const { user } = renderTemplates();
    await findTable(LIST);
    await pickRowAction(user, LIST, "Welcome", "Send test");
    const dialog = await findDialog("Send a test of Welcome");
    expect((within(dialog).getByLabelText(/^Recipient/) as HTMLInputElement).value).toBe("admin@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));
    await waitFor(() =>
      expect(fake.mocks.sendEmail).toHaveBeenCalledWith({
        to: "admin@example.com",
        template: { id: "welcome", variables: { name: "Ada", user: { plan: "Pro" } } },
      }),
    );
    expect(await within(dialog).findByText(/Queued email_1/)).toBeTruthy();
  });

  it("renders and sends through one provider when one is picked", async () => {
    fake.mocks.tenantProviders.mockResolvedValue({
      providers: [{ id: "prov-1", name: "Main", type: "smtp", enabled: true } as never],
    });
    fake.mocks.renderEmailTemplate.mockResolvedValue(rendered());
    fake.mocks.testTenantProvider.mockResolvedValue({
      ok: true,
      messageId: "m-1",
      provider: { id: "prov-1", name: "Main", type: "smtp" },
      durationMs: 12,
    } as never);
    const { user } = renderTemplates();
    await findTable(LIST);
    await pickRowAction(user, LIST, "Welcome", "Send test");
    const dialog = await findDialog("Send a test of Welcome");
    await waitFor(() => expect(fake.mocks.tenantProviders).toHaveBeenCalled());
    await pickOption(user, "Send through", "Main (SMTP)", dialog);
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));
    await waitFor(() =>
      expect(fake.mocks.testTenantProvider).toHaveBeenCalledWith("prov-1", {
        to: "admin@example.com",
        subject: "Welcome Ada",
        html: "<p>Hi Ada</p>",
        text: "Hi Ada",
      }),
    );
    expect(fake.mocks.renderEmailTemplate.mock.calls[0]).toEqual([
      "tpl-1",
      { variables: { name: "Ada", user: { plan: "Pro" } }, to: "admin@example.com" },
    ]);
    expect(await within(dialog).findByText("Sent through Main")).toBeTruthy();
  });

  it("reports invalid variables JSON without sending", async () => {
    const { user } = renderTemplates();
    await findTable(LIST);
    await pickRowAction(user, LIST, "Welcome", "Send test");
    const dialog = await findDialog("Send a test of Welcome");
    await setText(user, within(dialog).getByLabelText(/^Variables/), "[1]");
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));
    expect(await within(dialog).findByText("Variables must be a JSON object")).toBeTruthy();
    expect(fake.mocks.sendEmail).not.toHaveBeenCalled();
  });
});

describe("filterTemplates", () => {
  const rows = [
    { folderId: null, name: "Welcome", slug: "welcome", description: "Greets new users" },
    { folderId: "a", name: "Receipt", slug: "receipt", description: null },
  ];
  it("filters by folder and by every word of the query", () => {
    expect(filterTemplates(rows, ALL_TEMPLATES, "")).toHaveLength(2);
    expect(filterTemplates(rows, UNFILED_TEMPLATES, "").map((row) => row.slug)).toEqual(["welcome"]);
    expect(filterTemplates(rows, "a", "").map((row) => row.slug)).toEqual(["receipt"]);
    expect(filterTemplates(rows, ALL_TEMPLATES, "NEW greets").map((row) => row.slug)).toEqual(["welcome"]);
    expect(filterTemplates(rows, ALL_TEMPLATES, "new receipt")).toEqual([]);
  });
});

describe("email template helpers", () => {
  it("builds slugs, nested samples and the undeclared list", () => {
    expect(slugFromName("  Café Receipt #2 ")).toBe("cafe-receipt-2");
    expect(sampleValues([{ name: "a.b[0].c", required: false, sample: "x" }, { name: "__proto__.x", required: false, sample: "y" }])).toEqual({
      a: { b: [{ c: "x" }] },
    });
    expect(undeclaredVariables(["{{ a }} {{{ b }}} {{ tenant.name }} {{ bad path }} {{ a }}"], [{ name: "b", required: false }])).toEqual(["a"]);
    const curl = templateCurl("https://hub.example/", "welcome", { name: "O'Neil" });
    expect(curl).toContain('curl -X POST "https://hub.example/api/emails"');
    expect(curl).toContain("O'\\''Neil");
    expect(curl).toContain('"template": {');
  });
});
