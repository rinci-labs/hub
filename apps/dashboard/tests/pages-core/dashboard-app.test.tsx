import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import {
  api,
  type AppLog,
  type AuthSession,
  type DashboardApiKey,
  type DashboardUser,
  type EmailEvent,
  type ProviderStatus,
  type UsageEvent,
} from "@/api";
import { ApiUnreachableError } from "@/api-error";
import { Dashboard } from "@/dashboard-app";
import {
  count,
  dialogsClosed,
  fakeApi,
  findDialog,
  iso,
  makeSession,
  menuItemDisabled,
  openRowMenu,
  chooseRowAction,
  json,
  renderPage,
  stubFetch,
  pickFilter,
} from "./helpers";

const memberSession = (overrides: Partial<AuthSession> = {}) =>
  makeSession({ tenant: { id: "t-1", slug: "acme", name: "Acme", role: "member" }, ...overrides });

let withTokenSpy: ReturnType<typeof spyOn> | null = null;
let identityFetch: ReturnType<typeof stubFetch> | null = null;

afterEach(() => {
  withTokenSpy?.mockRestore();
  withTokenSpy = null;
  identityFetch?.restore();
  identityFetch = null;
});

function renderDashboard(
  options: {
    hash?: string;
    session?: AuthSession;
    api?: Parameters<typeof fakeApi>[0];
  } = {},
) {
  if (options.hash) window.location.hash = options.hash;
  const { fake, client } = fakeApi(options.api);
  withTokenSpy = spyOn(api, "withToken").mockImplementation(() => client);
  // Account security reads the Better Auth session; answer "no session".
  identityFetch = stubFetch(({ url }) => (url.includes("/api/identity/get-session") ? json(null) : undefined));
  const onLogout = mock(() => {});
  const onSessionChange = mock((_session: AuthSession) => {});
  const utils = renderPage(
    <Dashboard onLogout={onLogout} onSessionChange={onSessionChange} session={options.session ?? makeSession()} />,
  );
  return { ...utils, fake, onLogout, onSessionChange };
}

function pageTitle(): string {
  return screen.getByRole("heading", { level: 1 }).textContent ?? "";
}

// ------------------------------------------------------------------ data

function makeUser(overrides: Partial<DashboardUser> = {}): DashboardUser {
  return {
    id: "u-1",
    email: "ada@acme.dev",
    name: "Ada",
    role: "user",
    status: "active",
    apiKeyCount: 1,
    requestCount: 10,
    emailCount: 2,
    lastSeenAt: null,
    createdAt: iso,
    ...overrides,
  };
}

function makeKey(overrides: Partial<DashboardApiKey> = {}): DashboardApiKey {
  return {
    id: "k-1",
    userId: "u-1",
    userEmail: "ada@acme.dev",
    userName: "Ada",
    userRole: "user",
    name: "ci-key",
    keyPrefix: "hub_abcdef12",
    scopes: ["user", "emails:send"],
    createdAt: iso,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    ...overrides,
  };
}

function makeEmail(overrides: Partial<EmailEvent> = {}): EmailEvent {
  return {
    id: "e-1",
    userId: "u-1",
    apiKeyId: "k-1",
    requestId: "req-1",
    jobId: "job-1",
    to: "ada@example.com",
    subject: "Welcome aboard",
    status: "sent",
    provider: "smtp",
    messageId: "msg-1",
    error: null,
    metadata: {},
    createdAt: iso,
    ...overrides,
  };
}

function makeUsage(overrides: Partial<UsageEvent> = {}): UsageEvent {
  return {
    id: "us-1",
    userId: "u-1",
    apiKeyId: "k-1",
    authMethod: "api_key",
    requestId: "req-a",
    method: "POST",
    path: "/api/emails",
    statusCode: 202,
    durationMs: 12,
    userAgent: "curl/8",
    ip: "203.0.113.5",
    errorCode: null,
    createdAt: iso,
    ...overrides,
  };
}

function makeLog(overrides: Partial<AppLog> = {}): AppLog {
  return {
    id: "l-1",
    level: "info",
    message: "Worker started",
    requestId: null,
    userId: null,
    path: null,
    metadata: {},
    createdAt: iso,
    ...overrides,
  };
}

function provider(overrides: Partial<ProviderStatus> & Pick<ProviderStatus, "name">): ProviderStatus {
  return { order: 0, role: "primary", configured: true, ...overrides };
}

// ------------------------------------------------------------------ shell

describe("Dashboard shell", () => {
  it("groups the sidebar and marks the active page", async () => {
    renderDashboard({ hash: "#/analytics" });
    const nav = screen.getByRole("navigation", { name: "Dashboard" });
    const names = (group: string) =>
      within(within(nav).getByRole("list", { name: group }))
        .getAllByRole("link")
        .map((link) => link.textContent?.trim());
    expect(names("Overview")).toEqual(["Overview", "Analytics"]);
    expect(names("Email")).toEqual(["Email", "Email templates", "Email events"]);
    expect(names("AI & automation")).toEqual(["AI gateway", "Workflows", "Services"]);
    expect(names("Developers")).toEqual(["API keys", "API usage", "Logs"]);
    expect(names("Admin")).toEqual(["Users", "Tenant", "Settings"]);

    const active = within(nav).getByRole("link", { name: "Analytics" });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(active.getAttribute("href")).toBe("#/analytics");
    expect(within(nav).getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBeNull();
    expect(pageTitle()).toBe("Analytics");
  });

  it("shows the page description under the title", () => {
    renderDashboard({ hash: "#/email" });
    expect(pageTitle()).toBe("Email");
    expect(screen.getByText("Send email: sender domains, providers and a test send.")).toBeTruthy();
  });

  it("lists Cloudflare only for platform admins", async () => {
    renderDashboard({ session: makeSession({ platformAdmin: true }), hash: "#/overview" });
    const manage = within(screen.getByRole("navigation", { name: "Dashboard" })).getByRole("list", { name: "Admin" });
    expect(within(manage).getAllByRole("link").map((link) => link.textContent?.trim())).toEqual([
      "Users",
      "Tenant",
      "Settings",
      "Cloudflare",
    ]);
  });

  it("sends a tenant owner who is not a platform admin away from Cloudflare", async () => {
    renderDashboard({ hash: "#/cloudflare" });
    await waitFor(() => expect(window.location.hash).toBe("#/overview"));
    await waitFor(() => expect(pageTitle()).toBe("Overview"));
  });

  it("hides manager-only pages from members", () => {
    renderDashboard({ session: memberSession(), hash: "#/settings" });
    const manage = within(screen.getByRole("navigation", { name: "Dashboard" })).getByRole("list", { name: "Admin" });
    expect(within(manage).getAllByRole("link").map((link) => link.textContent?.trim())).toEqual(["Settings"]);
  });

  it("sends members away from manager-only pages", async () => {
    renderDashboard({ session: memberSession(), hash: "#/users" });
    await waitFor(() => expect(window.location.hash).toBe("#/overview"));
    await waitFor(() => expect(pageTitle()).toBe("Overview"));
  });

  it("renders the title of every page from the hash", async () => {
    const pages: Array<[string, string]> = [
      ["#/overview", "Overview"],
      ["#/analytics", "Analytics"],
      ["#/emails", "Email events"],
      ["#/usage", "API usage"],
      ["#/logs", "Logs"],
      ["#/email", "Email"],
      ["#/templates", "Email templates"],
      ["#/ai", "AI gateway"],
      ["#/services", "Services"],
      ["#/api-keys", "API keys"],
      ["#/workflows", "Workflows"],
      ["#/tenant", "Tenant"],
      ["#/users", "Users"],
      ["#/settings", "Settings"],
    ];
    renderDashboard({ hash: "#/overview" });
    for (const [hash, title] of pages) {
      window.location.hash = hash;
      await waitFor(() => expect(pageTitle()).toBe(title));
      await waitFor(() => expect(document.title).toBe(`${title} | Rinci Hub`));
    }
  });

  it("falls back to Overview for an unknown hash", () => {
    renderDashboard({ hash: "#/nowhere" });
    expect(pageTitle()).toBe("Overview");
  });

  it("reaches the Services page and loads its catalog", async () => {
    const { fake } = renderDashboard({ hash: "#/services" });
    expect(pageTitle()).toBe("Services");
    await waitFor(() => expect(fake.serviceCatalog).toHaveBeenCalled());
    expect(await screen.findByText("Service gateway")).toBeTruthy();
  });

  it("shows the Mine / All scope switch only on scoped pages", async () => {
    renderDashboard({ hash: "#/overview" });
    expect(screen.getByRole("radiogroup", { name: "Dashboard data scope" })).toBeTruthy();
    for (const hash of ["#/settings", "#/tenant", "#/ai", "#/email"]) {
      window.location.hash = hash;
      await waitFor(() => expect(count(screen.queryByRole("radiogroup", { name: "Dashboard data scope" }))).toBe(0));
    }
    window.location.hash = "#/logs";
    await waitFor(() => expect(count(screen.queryByRole("radiogroup", { name: "Dashboard data scope" }))).toBe(1));
  });

  it("starts managers on All and lets them switch to Mine", async () => {
    const { fake, user } = renderDashboard({ hash: "#/overview" });
    await waitFor(() => expect(fake.dashboard).toHaveBeenCalledWith("all"));
    await user.click(screen.getByRole("radio", { name: "Mine" }));
    await waitFor(() => expect(fake.dashboard).toHaveBeenCalledWith("mine"));
  });

  it("keeps members on Mine with All disabled", async () => {
    const { fake } = renderDashboard({ session: memberSession(), hash: "#/overview" });
    await waitFor(() => expect(fake.dashboard).toHaveBeenCalledWith("mine"));
    const all = screen.getByRole("radio", { name: "All" });
    expect(all.hasAttribute("disabled") || all.getAttribute("aria-disabled") === "true").toBe(true);
    expect(fake.dashboard.mock.calls.every(([scope]) => scope === "mine")).toBe(true);
  });

  it("refetches the page data from the refresh button", async () => {
    const { fake, user } = renderDashboard({ hash: "#/overview" });
    await screen.findByText("No failed emails in the last 24 hours.");
    const calls = fake.dashboard.mock.calls.length;
    const refresh = screen.getByRole("button", { name: "Refresh dashboard" });
    await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(false));
    await user.click(refresh);
    await waitFor(() => expect(fake.dashboard.mock.calls.length).toBeGreaterThan(calls));
    expect(fake.analytics.mock.calls.length).toBeGreaterThan(1);
  });

  it("calls onLogout from Sign out", async () => {
    const { user, onLogout } = renderDashboard({ hash: "#/settings" });
    await user.click(screen.getByRole("button", { name: /^Account menu for / }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it("shows the signed-in user and their role in the sidebar footer", () => {
    renderDashboard({ hash: "#/settings" });
    expect(screen.getByText("me@acme.dev")).toBeTruthy();
    expect(screen.getByText("ME")).toBeTruthy();
    expect(screen.getByText("Owner, Acme")).toBeTruthy();
  });

  it("names a platform admin's role in the footer", () => {
    renderDashboard({ hash: "#/settings", session: makeSession({ platformAdmin: true }) });
    expect(screen.getByText("Platform admin")).toBeTruthy();
  });

  it("shows a query error above the page", async () => {
    renderDashboard({
      hash: "#/logs",
      api: {
        logs: async () => {
          throw new Error("Logs are unavailable");
        },
      },
    });
    expect(await screen.findByText("Logs are unavailable")).toBeTruthy();
    // An empty list would read as "nothing happened".
    expect(count(screen.queryByRole("heading", { name: "System logs" }))).toBe(0);
  });

  it("does not carry a query error over to another page", async () => {
    renderDashboard({
      hash: "#/logs",
      api: {
        logs: async () => {
          throw new Error("Logs are unavailable");
        },
      },
    });
    await screen.findByText("Logs are unavailable");
    window.location.hash = "#/emails";
    expect(await screen.findByText("No emails yet")).toBeTruthy();
    expect(count(screen.queryByText("Logs are unavailable"))).toBe(0);
  });

  it("says when the API stops answering and clears it once it is back", async () => {
    let down = true;
    const { user } = renderDashboard({
      hash: "#/logs",
      api: {
        logs: async () => {
          if (down) throw new ApiUnreachableError();
          return { logs: [makeLog()] };
        },
      },
    });
    expect(await screen.findByText(/This page cannot be shown right now/)).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    down = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect((await screen.findAllByText("Worker started")).length).toBeGreaterThan(0);
    await waitFor(() => expect(count(screen.queryByText(/is not answering/))).toBe(0));

    // With data on screen, a new outage keeps it and says it may be old.
    down = true;
    await user.click(screen.getByRole("button", { name: "Refresh dashboard" }));
    expect(await screen.findByText(/What you see may be out of date/)).toBeTruthy();
    expect(screen.getAllByText("Worker started").length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ overview

describe("Overview", () => {
  it("fills the tiles from the summary and analytics", async () => {
    renderDashboard({
      hash: "#/overview",
      api: {
        dashboard: async () => ({
          totals: { requests: 12000, requests24h: 1234, errors24h: 7, emails: 900, emails24h: 56, failedEmails24h: 2 },
          recentUsage: [],
        }),
        analytics: async () => ({
          range: { since: iso, until: iso },
          totals: {
            requests: 1234,
            errors: 7,
            emails: 56,
            failedEmails: 2,
            activeUsers: 3,
            averageDurationMs: 42,
            failureRate: 0.125,
          },
          requestsByStatus: [],
          emailsByStatus: [],
          emailsByProvider: [],
          topRoutes: [],
        }),
      },
    });
    expect(await screen.findByText("2 failed emails in the last 24 hours.")).toBeTruthy();
    expect(screen.getByText("attention")).toBeTruthy();
    expect(screen.getByText("All workspace data")).toBeTruthy();
    expect(screen.getByText("1,234")).toBeTruthy();
    expect(screen.getByText("12,000 all time")).toBeTruthy();
    expect(screen.getByText("56")).toBeTruthy();
    expect(screen.getByText("900 all time")).toBeTruthy();
    expect(screen.getByText("12.5%")).toBeTruthy();
    expect(screen.getByText("7 API errors in 24h")).toBeTruthy();
    expect(screen.getByText("42ms")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Dashboard" });
    const inPage = screen.getAllByRole("link", { name: "Analytics" }).filter((link) => !nav.contains(link));
    expect(inPage.map((link) => link.getAttribute("href"))).toEqual(["#/analytics"]);
  });

  it("reads stable with no failed emails, for the current account of a member", async () => {
    renderDashboard({ hash: "#/overview", session: memberSession() });
    expect(await screen.findByText("No failed emails in the last 24 hours.")).toBeTruthy();
    expect(screen.getByText("stable")).toBeTruthy();
    expect(screen.getByText("Current account")).toBeTruthy();
  });

  it("uses the singular for one failed email", async () => {
    renderDashboard({
      hash: "#/overview",
      api: {
        dashboard: async () => ({
          totals: { requests: 1, requests24h: 1, errors24h: 0, emails: 1, emails24h: 1, failedEmails24h: 1 },
          recentUsage: [],
        }),
      },
    });
    expect(await screen.findByText("1 failed email in the last 24 hours.")).toBeTruthy();
  });
});

// ------------------------------------------------------------------ users

describe("Analytics page", () => {
  it("lists the top routes with their counts", async () => {
    renderDashboard({
      hash: "#/analytics",
      api: {
        analytics: async () => ({
          range: { since: iso, until: iso },
          totals: {
            requests: 1500,
            errors: 3,
            emails: 0,
            failedEmails: 0,
            activeUsers: 1,
            averageDurationMs: 20,
            failureRate: 0,
          },
          requestsByStatus: [],
          emailsByStatus: [],
          emailsByProvider: [],
          topRoutes: [{ path: "/api/emails/send", method: "POST", requests: 1500, errors: 3, averageDurationMs: 87 }],
        }),
      },
    });
    const table = await screen.findByRole("table", { name: "Top routes" });
    expect(within(table).getByText("/api/emails/send")).toBeTruthy();
    expect(within(table).getByText("POST")).toBeTruthy();
    expect(within(table).getByText("1,500")).toBeTruthy();
    expect(within(table).getByText("87ms")).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: "Requests" }).className).toContain("w-px");
  });

  it("has Traffic, AI models and Usage tabs, loading each panel when opened", async () => {
    const { user, fake } = renderDashboard({ hash: "#/analytics" });
    await screen.findByRole("tab", { name: "Traffic" });
    expect(fake.aiStats).not.toHaveBeenCalled();
    await user.click(screen.getByRole("tab", { name: "AI models" }));
    expect(await screen.findByText(/No AI calls in this range/)).toBeTruthy();
    expect(fake.aiStats).toHaveBeenCalledWith(7);
    await user.click(screen.getByRole("tab", { name: "Usage" }));
    expect(await screen.findByRole("heading", { name: "Usage by channel" })).toBeTruthy();
    expect(fake.usageReport).toHaveBeenCalledWith(30);
  });

  it("says when there are no routes", async () => {
    renderDashboard({ hash: "#/analytics" });
    expect(await screen.findByText("No API requests in the last 24 hours")).toBeTruthy();
    expect(screen.getByText("Calls made with an API key show up here.")).toBeTruthy();
  });
});

describe("Users page", () => {
  const users = [
    makeUser(),
    makeUser({ id: "u-2", email: "bob@acme.dev", name: null, role: "manager", status: "disabled" }),
  ];

  it("searches and filters users by status", async () => {
    const { user } = renderDashboard({ hash: "#/users", api: { users: async () => ({ users }) } });
    expect(await screen.findByText("2 of 2 accounts, with keys and recorded activity")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Users" });
    expect(within(table).getByText("ada@acme.dev")).toBeTruthy();
    expect(within(table).getByText("Unnamed")).toBeTruthy();

    await user.type(screen.getByRole("searchbox", { name: "Search email, name, or role" }), "manager");
    expect(screen.getByText("1 of 2 accounts, with keys and recorded activity")).toBeTruthy();
    expect(count(within(table).queryByText("ada@acme.dev"))).toBe(0);
    expect(within(table).getByText("bob@acme.dev")).toBeTruthy();

    await user.clear(screen.getByRole("searchbox", { name: "Search email, name, or role" }));
    await pickFilter(user, "Status", "Active");
    expect(screen.getByText("1 of 2 accounts, with keys and recorded activity")).toBeTruthy();
    expect(within(screen.getByRole("table", { name: "Users" })).getByText("ada@acme.dev")).toBeTruthy();

    await pickFilter(user, "Status", "Disabled");
    expect(within(screen.getByRole("table", { name: "Users" })).getByText("bob@acme.dev")).toBeTruthy();

    await user.type(screen.getByRole("searchbox", { name: "Search email, name, or role" }), "nobody");
    expect(await screen.findByText("No users match")).toBeTruthy();
  });

  it("renews a key through the confirm and shows the new secret once", async () => {
    const { user, fake } = renderDashboard({
      hash: "#/users",
      api: {
        apiKeys: async () => ({ apiKeys: [makeKey()] }),
        renewApiKey: async (id) => ({
          id: "k-2",
          name: "ci-key",
          keyPrefix: "hub_newnew12",
          token: " hub_newnew12_secret ",
          scopes: ["user"],
          expiresAt: null,
          createdAt: iso,
          revokedKeyId: id,
        }),
      },
    });
    await screen.findAllByText("ci-key");
    await chooseRowAction(user, "ci-key", "Renew");
    const confirm = await findDialog("Renew ci-key?");
    await user.click(within(confirm).getByRole("button", { name: "Renew key" }));
    expect(fake.renewApiKey).toHaveBeenCalledWith("k-1");

    const dialog = await findDialog("API key renewed");
    expect(within(dialog).getByText("New secret for ci-key. The previous key has been revoked.")).toBeTruthy();
    expect(within(dialog).getByText("hub_newnew12_secret")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Copy API key" }));
    expect(await navigator.clipboard.readText()).toBe("hub_newnew12_secret");
    expect(within(dialog).getByText("Copied")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await dialogsClosed("API key renewed");
  });

  it("does not renew when the confirm is cancelled", async () => {
    const { user, fake } = renderDashboard({ hash: "#/users", api: { apiKeys: async () => ({ apiKeys: [makeKey()] }) } });
    await screen.findAllByText("ci-key");
    await chooseRowAction(user, "ci-key", "Renew");
    const confirm = await findDialog("Renew ci-key?");
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await dialogsClosed("Renew ci-key?");
    expect(fake.renewApiKey).not.toHaveBeenCalled();
  });

  it("revokes a key through the confirm", async () => {
    const { user, fake } = renderDashboard({
      hash: "#/users",
      api: {
        apiKeys: async () => ({ apiKeys: [makeKey()] }),
        revokeApiKey: async (id) => ({
          id,
          name: "ci-key",
          keyPrefix: "hub_abcdef12",
          scopes: [],
          expiresAt: null,
          createdAt: iso,
          revokedAt: iso,
        }),
      },
    });
    await screen.findAllByText("ci-key");
    await chooseRowAction(user, "ci-key", "Revoke");
    const confirm = await findDialog("Revoke ci-key?");
    expect(within(confirm).getByText(/for ada@acme.dev will be rejected/)).toBeTruthy();
    await user.click(within(confirm).getByRole("button", { name: "Revoke key" }));
    await waitFor(() => expect(fake.revokeApiKey).toHaveBeenCalledWith("k-1"));
    await waitFor(() => expect(fake.apiKeys.mock.calls.length).toBeGreaterThan(1));
  });

  it("locks renew and revoke for a revoked key, masks prefixes and filters keys", async () => {
    const { user } = renderDashboard({
      hash: "#/users",
      api: {
        apiKeys: async () => ({
          apiKeys: [makeKey({ revokedAt: iso }), makeKey({ id: "k-2", name: "live-key", keyPrefix: "hub_live9999" })],
        }),
      },
    });
    await screen.findAllByText("live-key");
    await openRowMenu(user, "ci-key");
    expect(menuItemDisabled("Renew")).toBe(true);
    expect(menuItemDisabled("Revoke")).toBe(true);
    await user.keyboard("{Escape}");

    const table = screen.getByRole("table", { name: "API keys" });
    expect(within(table).getByText("hub_****99")).toBeTruthy();
    await user.click(within(table).getAllByRole("button", { name: "Show key prefix" })[1]!);
    expect(within(table).getByText("hub_live9999")).toBeTruthy();

    await pickFilter(user, "Key status", "Revoked");
    expect(count(within(screen.getByRole("table", { name: "API keys" })).queryByText("live-key"))).toBe(0);
    expect(within(screen.getByRole("table", { name: "API keys" })).getByText("ci-key")).toBeTruthy();
  });
});

// ------------------------------------------------------------------ settings

describe("Settings page", () => {
  it("registers a user with the services:invoke scope and shows the key once", async () => {
    const { user, fake } = renderDashboard({
      hash: "#/settings",
      api: {
        registerUser: async (input) => ({
          user: { id: "u-new", email: input.email, role: "user" },
          auth: { method: "api_key", provider: "internal", scopes: input.scopes ?? [] },
          tenant: null,
          platformAdmin: false,
          apiKey: {
            id: "k-new",
            name: "default",
            keyPrefix: "hub_new",
            token: "hub_new_secret_token",
            scopes: input.scopes ?? [],
            expiresAt: null,
            createdAt: iso,
          },
        }),
      },
    });
    await user.click(await screen.findByRole("button", { name: "Add user" }));
    const dialog = await findDialog("Add user");
    const submit = within(dialog).getByRole("button", { name: "Add user and key" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    await user.type(within(dialog).getByRole("textbox", { name: /^Email/ }), "grace@acme.dev");
    await user.type(within(dialog).getByLabelText("Name"), "Grace");
    expect((within(dialog).getByRole("checkbox", { name: "Email sending" }) as HTMLInputElement).checked).toBe(true);
    await user.click(within(dialog).getByRole("checkbox", { name: "Service gateway" }));
    await user.click(submit);

    await waitFor(() =>
      expect(fake.registerUser).toHaveBeenCalledWith({
        email: "grace@acme.dev",
        name: "Grace",
        scopes: ["user", "emails:send", "services:invoke"],
      }),
    );
    const key = await findDialog("User added");
    expect(within(key).getByText("Created grace@acme.dev with a new API key.")).toBeTruthy();
    expect(within(key).getByText("hub_new_secret_token")).toBeTruthy();
    await user.click(within(key).getByRole("button", { name: "Copy API key" }));
    expect(await navigator.clipboard.readText()).toBe("hub_new_secret_token");
  });

  it("rejects an invalid email and shows a registration error", async () => {
    const { user, fake } = renderDashboard({
      hash: "#/settings",
      api: {
        registerUser: async () => {
          throw new Error("Email already registered");
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Add user" }));
    const dialog = await findDialog("Add user");
    const email = within(dialog).getByRole("textbox", { name: /^Email/ });
    await user.type(email, "nope");
    expect(within(dialog).getByText("Use a valid email address.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Add user and key" }).hasAttribute("disabled")).toBe(true);
    await user.clear(email);
    await user.type(email, "dup@acme.dev");
    await user.click(within(dialog).getByRole("button", { name: "Add user and key" }));
    expect(await within(dialog).findByText("Email already registered")).toBeTruthy();
    expect(fake.registerUser).toHaveBeenCalledTimes(1);
  });

  it("hides registration from members", async () => {
    renderDashboard({ hash: "#/settings", session: memberSession() });
    expect(await screen.findByText("Access")).toBeTruthy();
    expect(count(screen.queryByRole("button", { name: "Add user" }))).toBe(0);
    expect(screen.getByText("limited")).toBeTruthy();
  });

  it("no longer holds the test send, which moved to the Email page", async () => {
    renderDashboard({ hash: "#/settings" });
    expect(await screen.findByText("Platform email providers")).toBeTruthy();
    expect(count(screen.queryByRole("button", { name: "Send test email" }))).toBe(0);
  });

  describe("platform providers", () => {
    const providers = [
      provider({ name: "smtp", order: 0, role: "primary", host: "smtp.example.com" }),
      provider({ name: "resend", order: 1, role: "fallback", endpoint: "api.resend.com" }),
      provider({ name: "zoho", order: 2, role: "disabled", configured: false }),
    ];
    const providersApi = { providers: async () => ({ order: ["smtp", "resend"] as ProviderStatus["name"][], providers }) };

    it("disables a provider only after confirming", async () => {
      const { user, fake } = renderDashboard({ hash: "#/settings", api: providersApi });
      await user.click(await screen.findByRole("button", { name: "Disable smtp" }));
      const confirm = await findDialog("Disable smtp?");
      await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
      await dialogsClosed("Disable smtp?");
      expect(fake.updateProviders).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Disable smtp" }));
      await user.click(within(await findDialog("Disable smtp?")).getByRole("button", { name: "Disable provider" }));
      await waitFor(() => expect(fake.updateProviders).toHaveBeenCalledWith({ enabled: { smtp: false } }));
    });

    it("enables a disabled provider without a confirm", async () => {
      const { user, fake } = renderDashboard({ hash: "#/settings", api: providersApi });
      await user.click(await screen.findByRole("button", { name: "Enable zoho" }));
      await waitFor(() => expect(fake.updateProviders).toHaveBeenCalledWith({ enabled: { zoho: true } }));
      expect(count(screen.queryByRole("dialog"))).toBe(0);
    });

    it("reorders the enabled providers", async () => {
      const { user, fake } = renderDashboard({ hash: "#/settings", api: providersApi });
      const up = await screen.findByRole("button", { name: "Move smtp up" });
      expect(up.hasAttribute("disabled")).toBe(true);
      expect(screen.getByRole("button", { name: "Move resend down" }).hasAttribute("disabled")).toBe(true);
      expect(count(screen.queryByRole("button", { name: "Move zoho up" }))).toBe(0);
      await user.click(screen.getByRole("button", { name: "Move resend up" }));
      await waitFor(() => expect(fake.updateProviders).toHaveBeenCalledWith({ order: ["resend", "smtp"] }));
      await user.click(screen.getByRole("button", { name: "Move smtp down" }));
      await waitFor(() => expect(fake.updateProviders).toHaveBeenCalledTimes(2));
    });

    it("shows providers read-only to members", async () => {
      renderDashboard({ hash: "#/settings", session: memberSession(), api: providersApi });
      expect(await screen.findByText("Routing order and readiness")).toBeTruthy();
      expect(screen.getByText("smtp.example.com")).toBeTruthy();
      expect(count(screen.queryByRole("button", { name: "Disable smtp" }))).toBe(0);
    });
  });
});

// ------------------------------------------------------------------ email page

describe("Email page", () => {
  it("sends a test email and reports the queued id", async () => {
    const { user, fake } = renderDashboard({ hash: "#/email" });
    const send = await screen.findByRole("button", { name: "Send test email" });
    expect(send.hasAttribute("disabled")).toBe(true);
    await user.type(screen.getByLabelText(/Recipient/), "ada@example.com");
    await user.click(screen.getByRole("button", { name: "Send test email" }));
    await waitFor(() =>
      expect(fake.sendEmail).toHaveBeenCalledWith({
        to: "ada@example.com",
        subject: "Rinci Hub test email",
        text: "Sent from the Rinci Hub dashboard.",
      }),
    );
    expect(await screen.findByText(/^Queued em_1\./)).toBeTruthy();
  });

  it("sends the body as HTML when asked, and shows a send error", async () => {
    const { user, fake } = renderDashboard({
      hash: "#/email",
      api: {
        sendEmail: async () => {
          throw new Error("Sender domain not verified");
        },
      },
    });
    await user.type(await screen.findByLabelText(/Recipient/), "ada@example.com");
    await user.click(screen.getByRole("checkbox", { name: "Send body as HTML" }));
    await user.click(screen.getByRole("button", { name: "Send test email" }));
    await waitFor(() => expect(fake.sendEmail).toHaveBeenCalledTimes(1));
    expect(fake.sendEmail.mock.calls[0]![0]).toMatchObject({ html: "Sent from the Rinci Hub dashboard." });
    expect(await screen.findByText("Sender domain not verified")).toBeTruthy();
  });

  it("lists the recent emails and links to Email events", async () => {
    const { fake } = renderDashboard({
      hash: "#/email",
      api: {
        emailEvents: async () => ({
          emailEvents: [makeEmail({ id: "e-x", status: "failed", error: "Mailbox full", to: "bounce@example.com" })],
        }),
      },
    });
    const list = await screen.findByRole("list", { name: "Recent emails" });
    expect(within(list).getByText("bounce@example.com")).toBeTruthy();
    expect(within(list).getByText("Mailbox full")).toBeTruthy();
    expect(fake.emailEvents).toHaveBeenCalledWith("all", 30);
    expect(screen.getByRole("link", { name: "All email events" }).getAttribute("href")).toBe("#/emails");
  });

  it("shows one recent email row for the events of the same job, with its latest status", async () => {
    renderDashboard({
      hash: "#/email",
      api: {
        emailEvents: async () => ({
          emailEvents: [
            makeEmail({ id: "e-sent", status: "sent", createdAt: "2026-01-01T10:00:02.000Z" }),
            makeEmail({ id: "e-processing", status: "processing", createdAt: "2026-01-01T10:00:01.000Z" }),
            makeEmail({ id: "e-queued", status: "queued", createdAt: "2026-01-01T10:00:00.000Z" }),
          ],
        }),
      },
    });
    const list = await screen.findByRole("list", { name: "Recent emails" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText("sent")).toBeTruthy();
    expect(within(list).queryByText("queued")).toBeNull();
  });

  it("refreshes the recent emails after a test send", async () => {
    const { user, fake } = renderDashboard({ hash: "#/email" });
    await screen.findByText(/No emails yet/);
    const before = fake.emailEvents.mock.calls.length;
    await user.type(screen.getByLabelText(/Recipient/), "ada@example.com");
    await user.click(screen.getByRole("button", { name: "Send test email" }));
    await waitFor(() => expect(fake.emailEvents.mock.calls.length).toBeGreaterThan(before));
  });

  it("shows sender domains and providers to tenant admins", async () => {
    renderDashboard({ hash: "#/email" });
    expect(await screen.findByText("Sender domains")).toBeTruthy();
    expect(screen.getByText("Email providers")).toBeTruthy();
    expect(screen.getByText(/How sending works/)).toBeTruthy();
  });

  it("tells members who manages domains and providers, without loading them", async () => {
    const { fake } = renderDashboard({ hash: "#/email", session: memberSession() });
    expect(await screen.findByText("Sender domains and providers")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send test email" })).toBeTruthy();
    expect(fake.emailEvents).toHaveBeenCalledWith("mine", 30);
    expect(fake.tenantDomains).not.toHaveBeenCalled();
    expect(fake.tenantProviders).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ email events

describe("Email events page", () => {
  const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const apiKeyUuid = "0b9f3c1e-7d2a-4c55-9e61-2f8a1b3c4d5e";
  const userUuid = "5e4d3c2b-1a09-4f8e-8d7c-6b5a49382716";
  const events = [
    makeEmail({
      id: "e-fail",
      jobId: "job-fail",
      requestId: "req-fail",
      to: "bounce@example.com",
      subject: "Password reset",
      status: "failed",
      error: "Mailbox full",
      metadata: { campaign: "reset" },
    }),
    makeEmail({ id: "e-sent", jobId: "job-sent", requestId: "req-sent" }),
  ];
  // One email recorded three times as it moves through the queue, newest first.
  const lifecycle = [
    makeEmail({
      id: "e-3",
      jobId: "job-9",
      status: "sent",
      provider: "resend",
      apiKeyId: apiKeyUuid,
      userId: userUuid,
      createdAt: "2026-12-01T10:00:05.000Z",
    }),
    makeEmail({
      id: "e-2",
      jobId: "job-9",
      status: "processing",
      provider: null,
      apiKeyId: apiKeyUuid,
      userId: userUuid,
      createdAt: "2026-12-01T10:00:02.000Z",
    }),
    makeEmail({
      id: "e-1",
      jobId: "job-9",
      status: "queued",
      provider: null,
      apiKeyId: apiKeyUuid,
      userId: userUuid,
      createdAt: "2026-12-01T10:00:00.000Z",
    }),
  ];

  it("filters and searches emails", async () => {
    const { user } = renderDashboard({ hash: "#/emails", api: { emailEvents: async () => ({ emailEvents: events }) } });
    expect(await screen.findByText("2 of 2 loaded emails")).toBeTruthy();
    await pickFilter(user, "Status", "Failed");
    expect(screen.getByText("1 of 2 loaded emails")).toBeTruthy();
    expect(count(screen.queryAllByText("Welcome aboard"))).toBe(0);

    await pickFilter(user, "Status", "All");
    await user.type(screen.getByRole("searchbox"), "welcome");
    expect(screen.getByText("1 of 2 loaded emails")).toBeTruthy();
    expect(count(screen.queryAllByText("Password reset"))).toBe(0);
  });

  it("shows one row per email with its latest status", async () => {
    const { user } = renderDashboard({ hash: "#/emails", api: { emailEvents: async () => ({ emailEvents: lifecycle }) } });
    expect(await screen.findByText("1 of 1 loaded emails")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Email events" });
    // Header row plus one row for the email.
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText("sent")).toBeTruthy();
    expect(within(table).queryByText("queued")).toBeNull();
    expect(within(table).getByText("resend")).toBeTruthy();

    await pickFilter(user, "Status", "Queued");
    expect(screen.getByText("0 of 1 loaded emails")).toBeTruthy();
    await pickFilter(user, "Status", "Sent");
    expect(screen.getByText("1 of 1 loaded emails")).toBeTruthy();
  });

  it("never shows raw IDs in the rows", async () => {
    renderDashboard({ hash: "#/emails", api: { emailEvents: async () => ({ emailEvents: lifecycle }) } });
    await screen.findByText("1 of 1 loaded emails");
    const table = screen.getByRole("table", { name: "Email events" });
    const cards = screen.getByRole("list", { name: "Email events" });
    expect(table.textContent).not.toMatch(uuidPattern);
    expect(cards.textContent).not.toMatch(uuidPattern);
    expect(within(table).queryByText("API key / user")).toBeNull();
  });

  it("lists the email's status history and its IDs in the dialog", async () => {
    const { user } = renderDashboard({ hash: "#/emails", api: { emailEvents: async () => ({ emailEvents: lifecycle }) } });
    await screen.findByText("1 of 1 loaded emails");
    await user.click(within(screen.getByRole("table", { name: "Email events" })).getByText("ada@example.com"));
    const dialog = await findDialog("Welcome aboard");
    const history = within(dialog).getByRole("list", { name: "Status history" });
    const steps = within(history).getAllByRole("listitem");
    expect(steps.map((step) => step.querySelector("[data-slot=badge], span")?.textContent)).toEqual([
      "queued",
      "processing",
      "sent",
    ]);
    expect(within(dialog).getByText(apiKeyUuid)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Copy API key ID" })).toBeTruthy();
    expect(within(dialog).getByText("job-9")).toBeTruthy();
  });

  it("offers Resend only for failed emails and does not open the details", async () => {
    const { user, fake } = renderDashboard({ hash: "#/emails", api: { emailEvents: async () => ({ emailEvents: events }) } });
    await screen.findAllByText("Welcome aboard");
    const resend = screen.getAllByRole("button", { name: "Resend" });
    // One in the table and one in the card list, both for the failed email.
    expect(resend.length).toBe(2);
    for (const button of resend) {
      expect(button.closest("tr, li")?.textContent).toContain("bounce@example.com");
    }
    await user.click(resend[0]!);
    await waitFor(() => expect(fake.resendEmailEvent).toHaveBeenCalledWith("e-fail"));
    expect(count(screen.queryAllByRole("dialog"))).toBe(0);
  });

  it("says what to do when there are no emails yet", async () => {
    renderDashboard({ hash: "#/emails" });
    expect(await screen.findByText("No emails yet")).toBeTruthy();
    expect(screen.getByText("Send a test email from the Email page to check your setup.")).toBeTruthy();
  });

  it("opens the detail dialog with the event in its body", async () => {
    const { user } = renderDashboard({ hash: "#/emails", api: { emailEvents: async () => ({ emailEvents: events }) } });
    const table = await screen.findByRole("table");
    // The error shows under the recipient, not in its own column.
    expect(within(table).getByText("Mailbox full")).toBeTruthy();
    expect(within(table).queryByRole("columnheader", { name: "Error" })).toBeNull();
    await user.click(within(table).getByText("bounce@example.com"));
    const dialog = await findDialog("Password reset");
    expect(within(dialog).getByText("Delivery history, provider and request details.")).toBeTruthy();
    expect(within(dialog).getByText("Recipient")).toBeTruthy();
    expect(within(dialog).getByText("Mailbox full")).toBeTruthy();
    expect(within(dialog).getByText("job-fail")).toBeTruthy();
    expect(within(dialog).getByText(/"campaign": "reset"/)).toBeTruthy();
    await user.click(within(dialog).getAllByRole("button", { name: "Close" }).at(-1)!);
    await dialogsClosed("Password reset");
  });
});

// ------------------------------------------------------------------ usage

describe("API usage page", () => {
  const usage = [
    makeUsage(),
    makeUsage({ id: "us-2", method: "GET", path: "/api/ai/models", statusCode: 500, authMethod: "session", apiKeyId: null, errorCode: "UPSTREAM", requestId: "req-b" }),
  ];

  it("filters, searches and opens a request", async () => {
    const { user, fake } = renderDashboard({ hash: "#/usage", api: { usage: async () => ({ usage }) } });
    expect(await screen.findByText("2 of 2 loaded request records")).toBeTruthy();
    expect(fake.usage).toHaveBeenCalledWith("all", 50);

    await pickFilter(user, "Requests", "Errors");
    expect(screen.getByText("1 of 2 loaded request records")).toBeTruthy();
    await pickFilter(user, "Requests", "API key");
    expect(within(screen.getByRole("table")).getByText("/api/emails")).toBeTruthy();
    await pickFilter(user, "Requests", "OK");
    expect(screen.getByText("1 of 2 loaded request records")).toBeTruthy();
    await pickFilter(user, "Requests", "All");

    await user.type(screen.getByRole("searchbox"), "req-b");
    expect(screen.getByText("1 of 2 loaded request records")).toBeTruthy();

    await user.click(within(screen.getByRole("table")).getByText("/api/ai/models"));
    const dialog = await findDialog("GET /api/ai/models");
    expect(within(dialog).getByText("UPSTREAM")).toBeTruthy();
    expect(within(dialog).getByText("500")).toBeTruthy();
    expect(within(dialog).getByText("session")).toBeTruthy();
  });

  it("keeps API key and user IDs out of the rows and shows them in the dialog", async () => {
    const keyId = "0b9f3c1e-7d2a-4c55-9e61-2f8a1b3c4d5e";
    const rows = [makeUsage({ apiKeyId: keyId, userId: "5e4d3c2b-1a09-4f8e-8d7c-6b5a49382716" })];
    const { user } = renderDashboard({ hash: "#/usage", api: { usage: async () => ({ usage: rows }) } });
    await screen.findByText("1 of 1 loaded request records");
    const table = screen.getByRole("table", { name: "API usage" });
    expect(table.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(screen.getByRole("list", { name: "API usage" }).textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(within(table).getByText("API key")).toBeTruthy();
    await user.click(within(table).getByText("/api/emails"));
    const dialog = await findDialog("POST /api/emails");
    expect(within(dialog).getByText(keyId)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Copy API key ID" })).toBeTruthy();
  });

  it("says when nothing matches", async () => {
    const { user } = renderDashboard({ hash: "#/usage", api: { usage: async () => ({ usage }) } });
    await screen.findByText("2 of 2 loaded request records");
    await user.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getAllByText("No usage events match this filter.").length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ logs

describe("Logs page", () => {
  const logs = [
    makeLog(),
    makeLog({ id: "l-2", level: "error", message: "SMTP timeout", path: "/api/emails", requestId: "req-z", metadata: { attempt: 3 } }),
  ];

  it("filters by level, searches metadata and opens a log", async () => {
    const { user } = renderDashboard({ hash: "#/logs", api: { logs: async () => ({ logs }) } });
    expect(await screen.findByText("2 of 2 loaded operational signals")).toBeTruthy();
    await pickFilter(user, "Level", "Error");
    expect(screen.getByText("1 of 2 loaded operational signals")).toBeTruthy();
    await pickFilter(user, "Level", "Debug");
    expect(screen.getAllByText("No logs match this filter.").length).toBeGreaterThan(0);
    await pickFilter(user, "Level", "All");

    await user.type(screen.getByRole("searchbox"), "attempt");
    expect(screen.getByText("1 of 2 loaded operational signals")).toBeTruthy();

    await user.click(within(screen.getByRole("table")).getByText("SMTP timeout"));
    const dialog = await findDialog("SMTP timeout");
    expect(within(dialog).getByText("req-z")).toBeTruthy();
    expect(within(dialog).getByText(/"attempt": 3/)).toBeTruthy();
  });

  it("keeps request and user IDs out of the rows", async () => {
    const requestId = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
    renderDashboard({
      hash: "#/logs",
      api: { logs: async () => ({ logs: [makeLog({ requestId, userId: "5e4d3c2b-1a09-4f8e-8d7c-6b5a49382716" })] }) },
    });
    await screen.findByText("1 of 1 loaded operational signals");
    const table = screen.getByRole("table", { name: "System logs" });
    expect(table.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(screen.getByRole("list", { name: "System logs" }).textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(within(table).getByText("info")).toBeTruthy();
  });

  it("says when a log has no metadata", async () => {
    const { user } = renderDashboard({ hash: "#/logs", api: { logs: async () => ({ logs }) } });
    await user.click(within(await screen.findByRole("table")).getByText("Worker started"));
    const dialog = await findDialog("Worker started");
    expect(within(dialog).getByText("No metadata recorded.")).toBeTruthy();
  });
});
