import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import { ApiClient, type AuthSession } from "@/api";
import { ApiKeysPage } from "@/dashboard/api-keys-page";
import type { ApiKeySummary } from "@/keys-api";
import { json, pathOf, stubFetch, type Captured, type FetchStub } from "../logic/fetch-stub";
import {
  adminSession,
  apiKeySession,
  expectAbsent,
  expectPresent,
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
} from "../pages-build/render-page";

/**
 * ApiKeysPage against a real ApiClient whose fetch is stubbed, so the tests
 * check the exact requests (method, path, body) the page sends.
 */

setDefaultTimeout(30_000);
quietQueryErrors();

const BASE = "https://hub.example.test";
const TABLE = "API keys";
const DAY = 24 * 60 * 60 * 1000;

function key(overrides: Partial<ApiKeySummary> = {}): ApiKeySummary {
  return {
    id: "key-1",
    name: "billing-service",
    keyPrefix: "hub_1a2b3c4d",
    scopes: ["emails:send"],
    createdAt: "2026-01-02T00:00:00Z",
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    status: "active",
    owner: { id: "user-admin", email: "admin@example.com", name: "Ada" },
    ...overrides,
  };
}

type Route = (call: Captured) => Response | undefined;

let stub: FetchStub;
let mine: ApiKeySummary[];
let everyone: ApiKeySummary[];
let extra: Route[];

function body(call: Captured): Record<string, unknown> {
  return JSON.parse(call.body ?? "null") as Record<string, unknown>;
}

function requests(method: string, pathPrefix: string): Captured[] {
  return stub.calls.filter((call) => call.method === method && pathOf(call).startsWith(pathPrefix));
}

beforeEach(() => {
  mine = [key()];
  everyone = [key(), key({ id: "key-2", name: "crm-sync", owner: { id: "u2", email: "bob@example.com", name: null } })];
  extra = [];
  stub = stubFetch((call) => {
    for (const route of extra) {
      const response = route(call);
      if (response) return response;
    }
    const path = pathOf(call);
    if (call.method === "GET" && path === "/api/auth/api-keys") return json({ apiKeys: mine, all: false });
    if (call.method === "GET" && path === "/api/auth/api-keys?all=true") return json({ apiKeys: everyone, all: true });
    return json({ error: { message: `Unexpected ${call.method} ${path}` } }, { status: 500 });
  });
});

afterEach(() => {
  stub.restore();
});

function renderKeys(session: AuthSession = adminSession()) {
  const client = new ApiClient(BASE, session.token || undefined, "acme");
  return renderPage(<ApiKeysPage cacheKey="test" client={client} session={session} />);
}

describe("ApiKeysPage: list", () => {
  it("asks for a tenant when none is selected and sends nothing", () => {
    renderKeys(noTenantSession());
    expect(screen.getByText("Select or create a tenant first.")).toBeTruthy();
    expect(stub.calls).toHaveLength(0);
  });

  it("explains the page and lists the caller's own keys", async () => {
    mine = [
      key({ lastUsedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(), scopes: ["emails:send", "ai:invoke"] }),
    ];
    renderKeys(memberSession());
    expect(screen.getByText(/let your apps and scripts call the hub/)).toBeTruthy();
    await findTable(TABLE);
    const [row] = rowTexts(TABLE);
    expect(row).toContain("billing-service");
    expect(row).toContain("hub_1a2b3c4d");
    expect(row).toContain("Send email");
    expect(row).toContain("Call AI models");
    expect(row).toContain("3 hours ago");
    expect(row).toContain("Active");
    expect(requests("GET", "/api/auth/api-keys")).toHaveLength(1);
    expect(pathOf(stub.calls[0]!)).toBe("/api/auth/api-keys");
    // Members have no Mine / Everyone switch and no owner column.
    expectAbsent(screen.queryByRole("radiogroup", { name: "Whose keys" }));
    expectAbsent(within(table(TABLE)).queryByText("Owner"));
  });

  it("shows expired and revoked keys with badges, and no actions on revoked keys", async () => {
    mine = [
      key({ id: "a", name: "old", status: "expired", expiresAt: new Date(Date.now() - DAY).toISOString() }),
      key({ id: "b", name: "gone", status: "revoked", revokedAt: "2026-02-01T00:00:00Z" }),
    ];
    renderKeys(memberSession());
    await findTable(TABLE);
    const [expired, revoked] = rowTexts(TABLE);
    expect(expired).toContain("Expired");
    expect(revoked).toContain("Revoked");
    expectPresent(within(table(TABLE)).queryByRole("button", { name: "Actions for old" }));
    expectAbsent(within(table(TABLE)).queryByRole("button", { name: "Actions for gone" }));
  });

  it("filters by status and search", async () => {
    mine = [
      key({ id: "a", name: "alpha" }),
      key({ id: "b", name: "beta", status: "revoked", revokedAt: "2026-02-01T00:00:00Z" }),
      key({ id: "c", name: "gamma", keyPrefix: "hub_zzzz" }),
    ];
    const { user } = renderKeys(memberSession());
    await findTable(TABLE);
    expect(rowTexts(TABLE)).toHaveLength(3);

    const status = screen.getByRole("radiogroup", { name: "Key status" });
    await user.click(within(status).getByRole("radio", { name: "Revoked" }));
    await waitFor(() => expect(rowTexts(TABLE)).toHaveLength(1));
    expect(rowTexts(TABLE)[0]).toContain("beta");

    await user.click(within(status).getByRole("radio", { name: "All" }));
    await user.type(screen.getByRole("searchbox", { name: "Search keys" }), "zzzz");
    await waitFor(() => expect(rowTexts(TABLE)).toHaveLength(1));
    expect(rowTexts(TABLE)[0]).toContain("gamma");

    await user.click(within(status).getByRole("radio", { name: "Expired" }));
    expect(await screen.findByText("No keys match")).toBeTruthy();
  });

  it("lets admins switch to everyone's keys with the owner shown", async () => {
    const { user } = renderKeys(adminSession());
    await findTable(TABLE);
    await user.click(within(screen.getByRole("radiogroup", { name: "Whose keys" })).getByRole("radio", { name: "Everyone" }));
    await waitFor(() => expect(rowTexts(TABLE)).toHaveLength(2));
    expect(requests("GET", "/api/auth/api-keys?all=true")).toHaveLength(1);
    expect(within(table(TABLE)).getByText("Owner")).toBeTruthy();
    expect(rowTexts(TABLE)[1]).toContain("bob@example.com");
  });

  it("shows an empty state whose button opens the create form", async () => {
    mine = [];
    const { user } = renderKeys();
    expect(await screen.findByText("You have no API keys yet")).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Create key" });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[1]!);
    expect(await findDialog("Create API key")).toBeTruthy();
  });

  it("shows the API error when the list fails", async () => {
    extra.push((call) =>
      call.method === "GET" ? json({ error: { message: "Database unavailable" } }, { status: 503 }) : undefined,
    );
    renderKeys();
    expect(await screen.findByText(/Database unavailable/)).toBeTruthy();
  });

  it("is read-only for API key sessions", async () => {
    renderKeys(apiKeySession(["user", "emails:send"]));
    await findTable(TABLE);
    expect(screen.getByText(/signed in with an API key, so this page is read-only/)).toBeTruthy();
    expectAbsent(screen.queryByRole("button", { name: "Create key" }));
    expectAbsent(within(table(TABLE)).queryByRole("button", { name: "Actions for billing-service" }));
  });
});

describe("ApiKeysPage: create", () => {
  it("creates a key, shows the token once with a curl example, and closes only after the acknowledgement", async () => {
    extra.push((call) =>
      call.method === "POST" && pathOf(call) === "/api/auth/api-keys"
        ? json({
            id: "new",
            name: "worker",
            keyPrefix: "hub_secret12",
            token: "hub_secret1234567890",
            scopes: ["emails:send", "tasks:enqueue"],
            expiresAt: null,
            createdAt: "2026-03-01T00:00:00Z",
          })
        : undefined,
    );
    const { user } = renderKeys();
    await findTable(TABLE);
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const dialog = await findDialog("Create API key");

    // Only grantable scopes: no Full access for a tenant owner.
    expectAbsent(within(dialog).queryByRole("checkbox", { name: /Full access/ }));
    expect(within(dialog).getByText("POST /api/emails")).toBeTruthy();

    await user.type(within(dialog).getByLabelText(/^Name/), "worker");
    await user.click(within(dialog).getByRole("checkbox", { name: /Queue tasks/ }));
    await pickOption(user, "Expiry", "Never", dialog);
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));

    const reveal = await findDialog("Your new API key");
    const [post] = requests("POST", "/api/auth/api-keys");
    expect(body(post!)).toEqual({ name: "worker", scopes: ["emails:send", "tasks:enqueue"], expiresAt: null });
    expect(within(reveal).getByText("hub_secret1234567890")).toBeTruthy();
    expect(within(reveal).getByText(/curl -X POST/)).toBeTruthy();
    expect(within(reveal).getByRole("button", { name: "Copy API key" })).toBeTruthy();

    const done = within(reveal).getByRole("button", { name: "Done" });
    expect(done.hasAttribute("disabled") || done.getAttribute("aria-disabled") === "true" || done.hasAttribute("data-disabled")).toBe(true);
    // Cancel does nothing until the box is ticked.
    await user.click(within(reveal).getByRole("button", { name: "Cancel" }));
    expect(await findDialog("Your new API key")).toBeTruthy();

    await user.click(within(reveal).getByRole("checkbox", { name: "I copied it" }));
    await user.click(within(reveal).getByRole("button", { name: "Done" }));
    await waitForNoDialog();
    expectAbsent(screen.queryByText("hub_secret1234567890"));
    // The list was refreshed after creating.
    await waitFor(() => expect(requests("GET", "/api/auth/api-keys").length).toBeGreaterThanOrEqual(2));
  });

  it("sends a 90-day expiry by default", async () => {
    extra.push((call) =>
      call.method === "POST"
        ? json({ id: "n", name: "x", keyPrefix: "hub_x", token: "hub_tok", scopes: ["emails:send"], expiresAt: null, createdAt: "2026-03-01T00:00:00Z" })
        : undefined,
    );
    const { user } = renderKeys();
    await findTable(TABLE);
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const dialog = await findDialog("Create API key");
    await user.type(within(dialog).getByLabelText(/^Name/), "x");
    const before = Date.now();
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    await findDialog("Your new API key");
    const sent = new Date(String(body(requests("POST", "/api/auth/api-keys")[0]!).expiresAt)).getTime();
    expect(sent).toBeGreaterThanOrEqual(before + 90 * DAY - 1000);
    expect(sent).toBeLessThanOrEqual(Date.now() + 90 * DAY + 1000);
  });

  it("validates name, permissions and a custom date before sending", async () => {
    const { user } = renderKeys();
    await findTable(TABLE);
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const dialog = await findDialog("Create API key");
    await user.click(within(dialog).getByRole("checkbox", { name: /Send email/ }));
    await pickOption(user, "Expiry", "On a date", dialog);
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    expect(within(dialog).getByText("Enter a name.")).toBeTruthy();
    expect(within(dialog).getByText("Pick at least one permission.")).toBeTruthy();
    expect(within(dialog).getByText("Pick a date.")).toBeTruthy();
    expect(requests("POST", "/api/auth/api-keys")).toHaveLength(0);
  });

  it("offers Full access to platform admins only, with a warning", async () => {
    const { user } = renderKeys({ ...adminSession(), platformAdmin: true });
    await findTable(TABLE);
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const dialog = await findDialog("Create API key");
    await user.click(within(dialog).getByRole("checkbox", { name: /Full access/ }));
    expect(within(dialog).getByText(/lets this key do anything its owner can/)).toBeTruthy();
  });

  it("shows the API error in the form", async () => {
    extra.push((call) =>
      call.method === "POST" ? json({ error: { message: "Missing required scope: user" } }, { status: 403 }) : undefined,
    );
    const { user } = renderKeys();
    await findTable(TABLE);
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const dialog = await findDialog("Create API key");
    await user.type(within(dialog).getByLabelText(/^Name/), "x");
    await user.click(within(dialog).getByRole("button", { name: "Create key" }));
    expect(await within(dialog).findByText(/Missing required scope: user/)).toBeTruthy();
  });
});

describe("ApiKeysPage: row actions", () => {
  it("edits only the changed fields", async () => {
    extra.push((call) =>
      call.method === "PATCH" ? json(key({ name: "billing-v2", scopes: ["emails:send", "workflows:run"] })) : undefined,
    );
    const { user } = renderKeys();
    await findTable(TABLE);
    await pickRowAction(user, TABLE, "billing-service", "Edit");
    const dialog = await findDialog("Edit billing-service");
    const name = within(dialog).getByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, "billing-v2");
    await user.click(within(dialog).getByRole("checkbox", { name: /Run workflows/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitForNoDialog();
    const [patch] = requests("PATCH", "/api/auth/api-keys/key-1");
    expect(body(patch!)).toEqual({ name: "billing-v2", scopes: ["emails:send", "workflows:run"] });
  });

  it("changes the expiry when asked", async () => {
    extra.push((call) => (call.method === "PATCH" ? json(key()) : undefined));
    mine = [key({ expiresAt: new Date(Date.now() + 5 * DAY).toISOString() })];
    const { user } = renderKeys();
    await findTable(TABLE);
    await pickRowAction(user, TABLE, "billing-service", "Edit");
    const dialog = await findDialog("Edit billing-service");
    await pickOption(user, "Expiry", "Never", dialog);
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitForNoDialog();
    expect(body(requests("PATCH", "/api/auth/api-keys/key-1")[0]!)).toEqual({ expiresAt: null });
  });

  it("revokes after a destructive confirmation", async () => {
    extra.push((call) =>
      call.method === "DELETE" ? json({ ...key(), revokedAt: "2026-03-01T00:00:00Z" }) : undefined,
    );
    const { user } = renderKeys();
    await findTable(TABLE);
    await pickRowAction(user, TABLE, "billing-service", "Revoke");
    const dialog = await findDialog("Revoke billing-service?");
    expect(within(dialog).getByText(/Apps using this key stop working/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Revoke key" }));
    await waitFor(() => expect(requests("DELETE", "/api/auth/api-keys/key-1")).toHaveLength(1));
  });

  it("does not revoke when the confirmation is cancelled", async () => {
    const { user } = renderKeys();
    await findTable(TABLE);
    await pickRowAction(user, TABLE, "billing-service", "Revoke");
    const dialog = await findDialog("Revoke billing-service?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitForNoDialog();
    expect(requests("DELETE", "/api/auth/api-keys")).toHaveLength(0);
  });

  it("renews after confirmation and shows the new token once", async () => {
    extra.push((call) =>
      call.method === "POST" && pathOf(call) === "/api/auth/api-keys/key-1/renew"
        ? json({
            id: "key-9",
            name: "billing-service",
            keyPrefix: "hub_renewed1",
            token: "hub_renewed_token_value",
            scopes: ["emails:send"],
            expiresAt: null,
            createdAt: "2026-03-01T00:00:00Z",
            revokedKeyId: "key-1",
          })
        : undefined,
    );
    const { user } = renderKeys();
    await findTable(TABLE);
    await pickRowAction(user, TABLE, "billing-service", "Renew");
    const confirmDialog = await findDialog("Renew billing-service?");
    await user.click(within(confirmDialog).getByRole("button", { name: "Renew key" }));
    const reveal = await findDialog("Your renewed API key");
    expect(within(reveal).getByText("hub_renewed_token_value")).toBeTruthy();
    expect(within(reveal).getByText(/old key for billing-service no longer works/)).toBeTruthy();
  });
});
