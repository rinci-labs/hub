import { beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import { defaultApiBase, type ServiceAccount, type ServicePreset } from "@/api";
import { ServicesPage } from "@/dashboard/services-page";
import {
  adminSession,
  apiKeySession,
  deferred,
  expectAbsent,
  expectPresent,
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

const PRESETS: ServicePreset[] = [
  {
    id: "tavily",
    label: "Tavily",
    description: "Web search for agents.",
    baseUrl: "https://api.tavily.com",
    authType: "bearer",
    docsUrl: "https://docs.tavily.com",
  },
  {
    id: "exa",
    label: "Exa",
    description: "Neural search.",
    baseUrl: "https://api.exa.ai",
    authType: "header",
    authName: "x-api-key",
    docsUrl: "https://docs.exa.ai",
  },
];

function account(overrides: Partial<ServiceAccount> = {}): ServiceAccount {
  return {
    id: "acc-1",
    service: "tavily",
    name: "tavily-main",
    priority: 0,
    enabled: true,
    config: {},
    baseUrl: "https://api.tavily.com",
    authType: "bearer",
    hasSecret: true,
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

setDefaultTimeout(30_000);
quietQueryErrors();

let fake: FakeClient;

beforeEach(() => {
  fake = fakeClient();
  fake.mocks.serviceCatalog.mockResolvedValue({ services: PRESETS });
  fake.mocks.serviceAccounts.mockResolvedValue({ accounts: [account()] });
});

function renderServices(session = adminSession()) {
  return renderPage(<ServicesPage cacheKey="test" client={fake.client} session={session} />);
}

const ACCOUNTS = "Service accounts";

describe("ServicesPage: list", () => {
  it("asks for a tenant when none is selected", () => {
    renderServices(noTenantSession());
    expect(screen.getByText("Select or create a tenant first.")).toBeTruthy();
    expect(fake.mocks.serviceAccounts).not.toHaveBeenCalled();
  });

  it("shows a loading skeleton, then the accounts", async () => {
    const pending = deferred<{ accounts: ServiceAccount[] }>();
    fake.mocks.serviceAccounts.mockReturnValue(pending.promise);
    const { container } = renderServices();
    await waitFor(() => expectPresent(container.querySelector('[aria-busy="true"]')));
    expectAbsent(screen.queryByRole("table", { name: ACCOUNTS }));

    pending.resolve({ accounts: [account()] });
    await findTable(ACCOUNTS);
    expectAbsent(container.querySelector('[aria-busy="true"]'));
    const [row] = rowTexts(ACCOUNTS);
    expect(row).toContain("tavily-main");
    expect(row).toContain("Tavily");
    expect(row).toContain("Bearer token");
    expect(row).toContain("Enabled");
  });

  it("shows the empty state, whose Add account button opens the form", async () => {
    fake.mocks.serviceAccounts.mockResolvedValue({ accounts: [] });
    const { user } = renderServices();
    expect(await screen.findByText("No service accounts yet")).toBeTruthy();
    const addButtons = screen.getAllByRole("button", { name: "Add account" });
    expect(addButtons).toHaveLength(2); // header action and empty-state action
    await user.click(addButtons[1]!);
    expect(await findDialog("Add service account")).toBeTruthy();
  });

  it("shows an error alert when the accounts query fails", async () => {
    fake.mocks.serviceAccounts.mockRejectedValue(new Error("Accounts unavailable"));
    renderServices();
    expect(await screen.findByText("Accounts unavailable")).toBeTruthy();
  });

  it("shows an error alert when the catalog query fails", async () => {
    fake.mocks.serviceCatalog.mockRejectedValue(new Error("Catalog unavailable"));
    renderServices();
    expect(await screen.findByText("Catalog unavailable")).toBeTruthy();
  });

  it("sorts accounts by service, then priority, then name, and marks custom services", async () => {
    fake.mocks.serviceAccounts.mockResolvedValue({
      accounts: [
        account({ id: "1", service: "tavily", name: "t-backup", priority: 5 }),
        account({ id: "2", service: "tavily", name: "t-main", priority: 1 }),
        account({ id: "3", service: "exa", name: "exa-b", priority: 1, authType: "header", config: { authName: "x-key" } }),
        account({ id: "4", service: "exa", name: "exa-a", priority: 1 }),
        account({ id: "5", service: "my-api", name: "mine", priority: 0, baseUrl: "https://my.example.com" }),
      ],
    });
    renderServices();
    await findTable(ACCOUNTS);
    const rows = rowTexts(ACCOUNTS);
    const names = rows.map((row) => ["t-backup", "t-main", "exa-b", "exa-a", "mine"].find((name) => row.includes(name)));
    expect(names).toEqual(["exa-a", "exa-b", "mine", "t-main", "t-backup"]);
    expect(rows[1]).toContain("Header: x-key");
    expect(rows[2]).toContain("custom");
    expect(rows[2]).toContain("https://my.example.com");
  });

  it("gives a tenant admin the Add button and row menus", async () => {
    renderServices();
    await findTable(ACCOUNTS);
    expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
    expect(within(table(ACCOUNTS)).getByRole("button", { name: "Actions for tavily-main" })).toBeTruthy();
  });

  it("is read-only for a member", async () => {
    renderServices(memberSession());
    await findTable(ACCOUNTS);
    expectAbsent(screen.queryByRole("button", { name: "Add account" }));
    expectAbsent(screen.queryByRole("button", { name: /Actions for/ }));
    expect(screen.getByText(/Only tenant admins can change them/)).toBeTruthy();
  });

  it("is read-only for an API key even with the invoke scope", async () => {
    renderServices(apiKeySession(["services:invoke"]));
    await findTable(ACCOUNTS);
    expectAbsent(screen.queryByRole("button", { name: "Add account" }));
    expectAbsent(screen.queryByRole("button", { name: /Actions for/ }));
  });
});

describe("ServicesPage: gateway card", () => {
  it("shows the endpoint and a curl example built on the API base", async () => {
    renderServices();
    const base = `${defaultApiBase.replace(/\/$/, "")}/api/services`;
    expect(screen.getByText(`${base}/<service>/<path>`)).toBeTruthy();
    const curl = screen.getByText((_, element) => element?.tagName === "PRE" && element.textContent?.startsWith("curl") === true);
    expect(curl.textContent).toContain(`curl -X POST "${base}/tavily/search"`);
    expect(curl.textContent).toContain("Authorization: Bearer $HUB_API_KEY");
  });
});

describe("ServicesPage: add account", () => {
  it("adds a preset account with the exact payload, then closes and refreshes", async () => {
    const created = account({ id: "acc-2", name: "tavily-two" });
    fake.mocks.createServiceAccount.mockResolvedValue(created);
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    expect(fake.mocks.serviceAccounts).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");
    // A preset hides the slug and the overrides.
    expectAbsent(within(dialog).queryByLabelText(/^Service slug/));
    expectAbsent(within(dialog).queryByLabelText(/^Base URL/));
    expect(within(dialog).getByRole("button", { name: /^Service/ }).textContent).toContain("Tavily");

    fake.mocks.serviceAccounts.mockResolvedValue({ accounts: [account(), created] });
    await user.type(within(dialog).getByLabelText(/^Name/), "  tavily-two ");
    await user.clear(within(dialog).getByLabelText(/^Priority/));
    await user.type(within(dialog).getByLabelText(/^Priority/), "3");
    await user.type(within(dialog).getByLabelText(/^API key/), "tvly-secret");
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));

    await waitFor(() => expect(fake.mocks.createServiceAccount).toHaveBeenCalledTimes(1));
    expect(fake.mocks.createServiceAccount.mock.calls[0]![0]).toEqual({
      name: "tavily-two",
      priority: 3,
      enabled: true,
      config: {},
      service: "tavily",
      secret: "tvly-secret",
    });
    await waitForNoDialog();
    expect(fake.mocks.serviceAccounts).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(rowTexts(ACCOUNTS).some((row) => row.includes("tavily-two"))).toBe(true));
  });

  it("shows field errors and does not submit while required fields are empty", async () => {
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");

    // No errors before the first submit.
    expectAbsent(within(dialog).queryByText("Enter a name."));
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));
    expect(await within(dialog).findByText("Enter a name.")).toBeTruthy();
    expect(within(dialog).getByText("Enter the API key.")).toBeTruthy();

    await user.clear(within(dialog).getByLabelText(/^Priority/));
    await user.type(within(dialog).getByLabelText(/^Priority/), "1001");
    expect(within(dialog).getByText("A whole number from 0 to 1000.")).toBeTruthy();
    expect(fake.mocks.createServiceAccount).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("keeps the modal open and shows the server error inside it", async () => {
    fake.mocks.createServiceAccount.mockRejectedValue(new Error("An account with that name exists"));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");
    await user.type(within(dialog).getByLabelText(/^Name/), "tavily-main");
    await user.type(within(dialog).getByLabelText(/^API key/), "secret");
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));

    expect(await within(dialog).findByText("An account with that name exists")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add service account" })).toBeTruthy();
    expect(fake.mocks.serviceAccounts).toHaveBeenCalledTimes(1);
  });

  it("reveals the preset overrides only when expanded and sends them as config", async () => {
    fake.mocks.createServiceAccount.mockResolvedValue(account({ id: "acc-9" }));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");

    expectAbsent(within(dialog).queryByLabelText(/^Base URL/));
    await user.click(within(dialog).getByRole("button", { name: "Override base URL or auth" }));
    const baseUrl = within(dialog).getByLabelText(/^Base URL/);
    expect(baseUrl.getAttribute("placeholder")).toBe("https://api.tavily.com");

    await user.type(baseUrl, "not a url");
    await user.type(within(dialog).getByLabelText(/^Name/), "proxy");
    await user.type(within(dialog).getByLabelText(/^API key/), "k");
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));
    expect(await within(dialog).findByText("Use a full http(s) URL.")).toBeTruthy();
    expect(fake.mocks.createServiceAccount).not.toHaveBeenCalled();

    await user.clear(baseUrl);
    await user.type(baseUrl, "https://proxy.example.com");
    await pickOption(user, "Auth type", "Query parameter", dialog);
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));
    expect(await within(dialog).findByText("Enter the parameter name.")).toBeTruthy();
    await user.type(within(dialog).getByLabelText(/^Parameter name/), "api_key");
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));

    await waitFor(() => expect(fake.mocks.createServiceAccount).toHaveBeenCalledTimes(1));
    expect(fake.mocks.createServiceAccount.mock.calls[0]![0]).toEqual({
      name: "proxy",
      priority: 0,
      enabled: true,
      config: { baseUrl: "https://proxy.example.com", authType: "query", authName: "api_key" },
      service: "tavily",
      secret: "k",
    });
  });

  // BUG: the preset's auth Select uses "" as the value of its "Preset default
  // (Bearer token)" option, and Rinci UI's Select treats "" as no selection, so
  // the trigger reads "Select..." instead of the preset default
  // (services-page.tsx, AccountModal overrides: value={form.authType || (preset ? "" : "bearer")}).
  it("shows the preset default auth as the selected auth option", async () => {
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");
    await user.click(within(dialog).getByRole("button", { name: "Override base URL or auth" }));
    expect(within(dialog).getByRole("button", { name: /^Auth type/ }).textContent).toContain("Preset default (Bearer token)");
  });

  it("uses a header preset's own header name without asking for one", async () => {
    fake.mocks.createServiceAccount.mockResolvedValue(account({ id: "acc-3", service: "exa" }));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");
    await pickOption(user, "Service", "Exa", dialog);
    await user.type(within(dialog).getByLabelText(/^Name/), "exa-main");
    await user.type(within(dialog).getByLabelText(/^API key/), "exa-key");
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));
    await waitFor(() => expect(fake.mocks.createServiceAccount).toHaveBeenCalledTimes(1));
    expect(fake.mocks.createServiceAccount.mock.calls[0]![0]).toEqual({
      name: "exa-main",
      priority: 0,
      enabled: true,
      config: {},
      service: "exa",
      secret: "exa-key",
    });
  });

  it("asks a custom service for slug, base URL and auth, and enforces the slug rules", async () => {
    fake.mocks.createServiceAccount.mockResolvedValue(account({ id: "acc-4", service: "my-api" }));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");
    await pickOption(user, "Service", "Custom service", dialog);

    const slug = within(dialog).getByLabelText(/^Service slug/);
    const baseUrl = within(dialog).getByLabelText(/^Base URL/);
    expect(within(dialog).getByRole("button", { name: /^Auth type/ }).textContent).toContain("Bearer token");
    expectAbsent(within(dialog).queryByRole("button", { name: "Override base URL or auth" }));

    await user.type(within(dialog).getByLabelText(/^Name/), "mine");
    await user.type(within(dialog).getByLabelText(/^API key/), "s3cret");
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));
    expect(await within(dialog).findByText("Enter a service slug.")).toBeTruthy();
    expect(within(dialog).getByText("Enter the API's base URL.")).toBeTruthy();

    // Typed upper case is lowered; reserved words and bad patterns are refused.
    await user.type(slug, "Accounts");
    expect((slug as HTMLInputElement).value).toBe("accounts");
    expect(within(dialog).getByText('"accounts" is reserved.')).toBeTruthy();
    await user.clear(slug);
    await user.type(slug, "-bad");
    expect(within(dialog).getByText("Lowercase letters, digits and dashes; start with a letter or digit.")).toBeTruthy();
    await user.clear(slug);
    await user.type(slug, "my_api");
    expect(within(dialog).getByText("Lowercase letters, digits and dashes; start with a letter or digit.")).toBeTruthy();
    await user.clear(slug);
    await user.type(slug, "my-api");
    expectAbsent(within(dialog).queryByText(/Lowercase letters/));
    expect(within(dialog).getByText("/api/services/my-api/...")).toBeTruthy();

    await user.type(baseUrl, "https://api.example.com/v1");
    await pickOption(user, "Auth type", "Header", dialog);
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));
    expect(await within(dialog).findByText("Enter the header name.")).toBeTruthy();
    expect(fake.mocks.createServiceAccount).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/^Header name/), "x-key");
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));

    await waitFor(() => expect(fake.mocks.createServiceAccount).toHaveBeenCalledTimes(1));
    expect(fake.mocks.createServiceAccount.mock.calls[0]![0]).toEqual({
      name: "mine",
      priority: 0,
      enabled: true,
      config: { baseUrl: "https://api.example.com/v1", authType: "header", authName: "x-key" },
      service: "my-api",
      secret: "s3cret",
    });
    await waitForNoDialog();
  });

  it("sends enabled: false when the Enabled box is cleared", async () => {
    fake.mocks.createServiceAccount.mockResolvedValue(account({ id: "acc-5" }));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const dialog = await findDialog("Add service account");
    await user.type(within(dialog).getByLabelText(/^Name/), "off");
    await user.type(within(dialog).getByLabelText(/^API key/), "k");
    await user.click(within(dialog).getByRole("checkbox", { name: "Enabled" }));
    await user.click(within(dialog).getByRole("button", { name: "Add account" }));
    await waitFor(() => expect(fake.mocks.createServiceAccount).toHaveBeenCalledTimes(1));
    expect(fake.mocks.createServiceAccount.mock.calls[0]![0]).toMatchObject({ name: "off", enabled: false });
  });
});

describe("ServicesPage: edit, toggle and delete", () => {
  it("pre-fills the edit form without the secret and omits an empty secret", async () => {
    fake.mocks.serviceAccounts.mockResolvedValue({
      accounts: [account({ priority: 4, config: { baseUrl: "https://eu.tavily.com" }, baseUrl: "https://eu.tavily.com" })],
    });
    fake.mocks.updateServiceAccount.mockResolvedValue(account({ name: "renamed" }));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await pickRowAction(user, ACCOUNTS, "tavily-main", "Edit");
    const dialog = await findDialog("Edit tavily-main");

    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("tavily-main");
    expect((within(dialog).getByLabelText(/^Priority/) as HTMLInputElement).value).toBe("4");
    const secret = within(dialog).getByLabelText(/^API key/) as HTMLInputElement;
    expect(secret.value).toBe("");
    expect(secret.getAttribute("placeholder")).toBe("Unchanged");
    // Overrides are open because the account has one, and the service is fixed.
    expect((within(dialog).getByLabelText(/^Base URL/) as HTMLInputElement).value).toBe("https://eu.tavily.com");
    expectAbsent(within(dialog).queryByRole("button", { name: /^Service/ }));

    await user.clear(within(dialog).getByLabelText(/^Name/));
    await user.type(within(dialog).getByLabelText(/^Name/), "renamed");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(fake.mocks.updateServiceAccount).toHaveBeenCalledTimes(1));
    const [id, input] = fake.mocks.updateServiceAccount.mock.calls[0]!;
    expect(id).toBe("acc-1");
    expect(input).toEqual({ name: "renamed", priority: 4, enabled: true, config: { baseUrl: "https://eu.tavily.com" } });
    expect("secret" in input).toBe(false);
    await waitForNoDialog();
    expect(fake.mocks.serviceAccounts).toHaveBeenCalledTimes(2);
  });

  it("sends a new secret when one is typed in the edit form", async () => {
    fake.mocks.updateServiceAccount.mockResolvedValue(account());
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await pickRowAction(user, ACCOUNTS, "tavily-main", "Edit");
    const dialog = await findDialog("Edit tavily-main");
    await user.type(within(dialog).getByLabelText(/^API key/), "rotated");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(fake.mocks.updateServiceAccount).toHaveBeenCalledTimes(1));
    expect(fake.mocks.updateServiceAccount.mock.calls[0]![1]).toEqual({
      name: "tavily-main",
      priority: 0,
      enabled: true,
      config: {},
      secret: "rotated",
    });
  });

  it("pre-fills a custom account's base URL and auth", async () => {
    fake.mocks.serviceAccounts.mockResolvedValue({
      accounts: [
        account({
          id: "c1",
          service: "my-api",
          name: "mine",
          baseUrl: "https://my.example.com",
          authType: "header",
          config: { baseUrl: "https://my.example.com", authType: "header", authName: "x-key" },
        }),
      ],
    });
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await pickRowAction(user, ACCOUNTS, "mine", "Edit");
    const dialog = await findDialog("Edit mine");
    expect((within(dialog).getByLabelText(/^Base URL/) as HTMLInputElement).value).toBe("https://my.example.com");
    expect((within(dialog).getByLabelText(/^Header name/) as HTMLInputElement).value).toBe("x-key");
    expectAbsent(within(dialog).queryByLabelText(/^Service slug/));
  });

  it("shows a server error inside the edit modal and keeps it open", async () => {
    fake.mocks.updateServiceAccount.mockRejectedValue(new Error("Update refused"));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await pickRowAction(user, ACCOUNTS, "tavily-main", "Edit");
    const dialog = await findDialog("Edit tavily-main");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByText("Update refused")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Edit tavily-main" })).toBeTruthy();
  });

  it("disables an enabled account and enables a disabled one from the row menu", async () => {
    fake.mocks.serviceAccounts.mockResolvedValue({
      accounts: [account(), account({ id: "acc-2", name: "spare", priority: 1, enabled: false })],
    });
    fake.mocks.updateServiceAccount.mockResolvedValue(account());
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    expect(rowTexts(ACCOUNTS)[1]).toContain("Disabled");

    await pickRowAction(user, ACCOUNTS, "tavily-main", "Disable");
    await waitFor(() => expect(fake.mocks.updateServiceAccount).toHaveBeenCalledWith("acc-1", { enabled: false }));
    await pickRowAction(user, ACCOUNTS, "spare", "Enable");
    await waitFor(() => expect(fake.mocks.updateServiceAccount).toHaveBeenCalledWith("acc-2", { enabled: true }));
    await waitFor(() => expect(fake.mocks.serviceAccounts).toHaveBeenCalledTimes(3));
  });

  it("asks before deleting: cancel keeps the account, confirm removes it", async () => {
    fake.mocks.removeServiceAccount.mockResolvedValue({ deleted: true });
    const { user } = renderServices();
    await findTable(ACCOUNTS);

    await pickRowAction(user, ACCOUNTS, "tavily-main", "Delete");
    let dialog = await findDialog("Delete tavily-main?");
    expect(within(dialog).getByText(/Calls to tavily stop using this account/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitForNoDialog();
    expect(fake.mocks.removeServiceAccount).not.toHaveBeenCalled();

    await pickRowAction(user, ACCOUNTS, "tavily-main", "Delete");
    dialog = await findDialog("Delete tavily-main?");
    await user.click(within(dialog).getByRole("button", { name: "Delete account" }));
    await waitFor(() => expect(fake.mocks.removeServiceAccount).toHaveBeenCalledWith("acc-1"));
    await waitFor(() => expect(fake.mocks.serviceAccounts).toHaveBeenCalledTimes(2));
  });

  it("shows a failed delete as an error alert", async () => {
    fake.mocks.removeServiceAccount.mockRejectedValue(new Error("Delete failed"));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await pickRowAction(user, ACCOUNTS, "tavily-main", "Delete");
    await user.click(within(await findDialog("Delete tavily-main?")).getByRole("button", { name: "Delete account" }));
    expect(await screen.findByText("Delete failed")).toBeTruthy();
  });
});

describe("ServicesPage: playground", () => {
  const ok = {
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: '{"results":[{"title":"x"}]}',
    account: "tavily-main",
    attempts: 2,
    durationMs: 42,
  };

  it("lists only services that have accounts", async () => {
    fake.mocks.serviceAccounts.mockResolvedValue({
      accounts: [account(), account({ id: "c", service: "my-api", name: "mine" })],
    });
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    const playground = screen.getByText("Try a request").closest("form")?.parentElement ?? document.body;
    const trigger = within(playground).getByRole("button", { name: /^Service/ });
    expect(trigger.textContent).toContain("my-api"); // first slug alphabetically
    await user.click(trigger);
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual(["my-api", "Tavily"]);
  });

  it("lays out Service, Method and Path without overlap, with the prefix as an adornment", async () => {
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    const path = screen.getByLabelText("Path");
    // The prefix sits in its own box beside the input, inside one bordered group.
    const group = path.closest("[data-slot=input-group]")!;
    expect(group).toBeTruthy();
    expect(group.firstElementChild?.textContent).toBe("/tavily/");
    expect(group.firstElementChild?.contains(path)).toBe(false);
    expect(path.className).not.toMatch(/(^|\s)pl-9(\s|$)/);
    // Dropdowns may shrink with their column instead of spilling into the next one.
    for (const name of [/^Service/, /^Method/]) {
      const trigger = screen.getByRole("button", { name });
      expect(trigger.className).toContain("min-w-0");
      expect(trigger.className).not.toContain("min-w-40");
    }
    // Stacked by default; the columns come from the card's width, not the window.
    const grid = path.closest(".grid.gap-3")!;
    expect(grid.className).toContain("@md/try:grid-cols-[minmax(0,1fr)_8.5rem]");
    expect(grid.className).not.toMatch(/(^|\s)sm:grid-cols/);
    await pickOption(user, "Method", "GET");
    expect(group.firstElementChild?.textContent).toBe("/tavily/");
  });

  it("is empty and disabled without accounts", async () => {
    fake.mocks.serviceAccounts.mockResolvedValue({ accounts: [] });
    renderServices();
    expect(await screen.findByText("Add an account first, then try a request here.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send request" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends method, path and body and shows status, account, attempts and pretty JSON", async () => {
    fake.mocks.callService.mockResolvedValue(ok);
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.type(screen.getByLabelText("Path"), "search");
    // Braces are special in user-event's keyboard syntax; paste the body instead.
    await user.click(screen.getByLabelText(/^JSON body/));
    await user.paste('{"query":"news"}');
    await user.click(screen.getByRole("button", { name: "Send request" }));

    await waitFor(() => expect(fake.mocks.callService).toHaveBeenCalledTimes(1));
    expect(fake.mocks.callService.mock.calls[0]![0]).toEqual({
      service: "tavily",
      method: "POST",
      path: "search",
      body: '{"query":"news"}',
    });
    expect(await screen.findByText("200 OK")).toBeTruthy();
    expect(screen.getByText("2 attempts")).toBeTruthy();
    expect(screen.getByText("42 ms")).toBeTruthy();
    expect(screen.getByText("application/json")).toBeTruthy();
    expect(screen.getByText((_, element) => element?.tagName === "SPAN" && element.textContent === "Account tavily-main")).toBeTruthy();
    const pretty = screen.getByText((_, element) => element?.tagName === "PRE" && element.textContent?.includes('"results"') === true);
    expect(pretty.textContent).toBe(JSON.stringify({ results: [{ title: "x" }] }, null, 2));
  });

  it("hides the body for GET and sends none", async () => {
    fake.mocks.callService.mockResolvedValue({ ...ok, attempts: 1, account: null, body: "plain text", headers: {} });
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByLabelText(/^JSON body/));
    await user.paste('{"a":1}');
    await pickOption(user, "Method", "GET");
    expectAbsent(screen.queryByLabelText(/^JSON body/));
    await user.type(screen.getByLabelText("Path"), "usage?x=1");
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(fake.mocks.callService).toHaveBeenCalledTimes(1));
    expect(fake.mocks.callService.mock.calls[0]![0]).toEqual({ service: "tavily", method: "GET", path: "usage?x=1" });
    expect(await screen.findByText("1 attempt")).toBeTruthy();
    expect(screen.getByText((_, element) => element?.tagName === "SPAN" && element.textContent === "Account none")).toBeTruthy();
    expect(screen.getByText("plain text")).toBeTruthy();
  });

  it("rejects an invalid JSON body before sending", async () => {
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByLabelText(/^JSON body/));
    await user.paste("{not json");
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText("The body is not valid JSON.")).toBeTruthy();
    expect(fake.mocks.callService).not.toHaveBeenCalled();
    // Editing the body clears the error.
    await user.type(screen.getByLabelText(/^JSON body/), "x");
    expectAbsent(screen.queryByText("The body is not valid JSON."));
  });

  it("shows a network failure as an error", async () => {
    fake.mocks.callService.mockRejectedValue(new Error("Network down"));
    const { user } = renderServices();
    await findTable(ACCOUNTS);
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText("Network down")).toBeTruthy();
  });

  it("blocks a member without the invoke scope", async () => {
    renderServices(memberSession());
    await findTable(ACCOUNTS);
    expect(screen.getByText(/This session cannot call the gateway/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send request" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets an API key with services:invoke send requests", async () => {
    fake.mocks.callService.mockResolvedValue(ok);
    const { user } = renderServices(apiKeySession(["services:invoke"]));
    await findTable(ACCOUNTS);
    expectAbsent(screen.queryByText(/This session cannot call the gateway/));
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(fake.mocks.callService).toHaveBeenCalledTimes(1));
    expect(fake.mocks.callService.mock.calls[0]![0]).toEqual({ service: "tavily", method: "POST", path: "" });
  });

  it("blocks an API key without the scope, even for a tenant admin", async () => {
    renderServices(apiKeySession(["ai:invoke"], "admin"));
    await findTable(ACCOUNTS);
    expect(screen.getByText(/This session cannot call the gateway/)).toBeTruthy();
    // A tenant-admin key still manages accounts.
    expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
  });
});
