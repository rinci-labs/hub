/**
 * Helpers for the page-level tests in this folder: a fake ApiClient whose
 * methods are bun mocks, sessions for each kind of caller, and a render that
 * wraps a page in the same providers as src/providers.tsx.
 */
import { afterAll, beforeAll, mock, type Mock } from "bun:test";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, getConfig, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiClient, type AuthSession, type TenantRole } from "@/api";
import { ConfirmProvider } from "@/components/kit";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Failed queries print no DOM: the pages are large and Testing Library's
 * DOM dump makes every failing waitFor take minutes. Restored after the file.
 */
export function quietQueryErrors() {
  let previous: ReturnType<typeof getConfig>["getElementError"];
  beforeAll(() => {
    previous = getConfig().getElementError;
    configure({
      getElementError: (message) => {
        const error = new Error(message ?? "query failed");
        error.name = "TestingLibraryElementError";
        return error;
      },
    });
  });
  afterAll(() => configure({ getElementError: previous }));
}

// ------------------------------------------------------------- fake client

type Method = {
  [K in keyof ApiClient]: ApiClient[K] extends (...args: never[]) => unknown ? K : never;
}[keyof ApiClient];

export type ClientMocks = {
  [K in Method]: Mock<ApiClient[K]>;
};

export type FakeClient = { client: ApiClient; mocks: ClientMocks };

/**
 * An ApiClient built from the real class with every method replaced by a
 * mock. Unset methods reject with "<name> not mocked" so a stray call shows
 * up in the page as an error instead of reaching the network.
 */
export function fakeClient(): FakeClient {
  const client = Object.create(ApiClient.prototype) as ApiClient;
  const mocks = {} as Record<string, Mock<(...args: unknown[]) => unknown>>;
  for (const name of Object.getOwnPropertyNames(ApiClient.prototype)) {
    if (name === "constructor") continue;
    const fn = mock((..._args: unknown[]): unknown => Promise.reject(new Error(`${name} not mocked`)));
    mocks[name] = fn;
    Object.defineProperty(client, name, { value: fn, configurable: true, writable: true });
  }
  return { client, mocks: mocks as unknown as ClientMocks };
}

/** A promise you settle from the test, for checking loading states. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ---------------------------------------------------------------- sessions

const tenant = (role: TenantRole) => ({ id: "tenant-1", slug: "acme", name: "Acme", role });

/** Tenant owner signed in with the Better Auth cookie: admin, can run everything. */
export function adminSession(): AuthSession {
  return {
    token: "",
    user: { id: "user-admin", email: "admin@example.com", name: "Ada", role: "user" },
    scopes: [],
    method: "session",
    tenant: tenant("owner"),
    platformAdmin: false,
  };
}

/** Tenant member signed in with the cookie: read-only, cannot invoke gateways. */
export function memberSession(): AuthSession {
  return {
    token: "",
    user: { id: "user-member", email: "member@example.com", name: "Max", role: "user" },
    scopes: [],
    method: "session",
    tenant: tenant("member"),
    platformAdmin: false,
  };
}

/** API key of a tenant member, with the given scopes. */
export function apiKeySession(scopes: string[], role: TenantRole = "member"): AuthSession {
  return {
    token: "hub_test_key",
    user: { id: "user-key", email: "key@example.com", name: null, role: "user" },
    scopes,
    method: "api_key",
    tenant: tenant(role),
    platformAdmin: false,
  };
}

/** Any session without a selected tenant. */
export function noTenantSession(): AuthSession {
  return { ...adminSession(), tenant: null };
}

// ------------------------------------------------------------------ render

export function renderPage(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  const result = render(
    <TooltipProvider>
      <QueryClientProvider client={queryClient}>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </QueryClientProvider>
    </TooltipProvider>,
  );
  return { ...result, user, queryClient };
}

// ------------------------------------------------------------- dom helpers

/** The open modal dialog (Rinci UI renders it with role="dialog"). */
export async function findDialog(name?: string | RegExp) {
  return name === undefined ? screen.findByRole("dialog") : screen.findByRole("dialog", { name });
}

/**
 * Assert an element is not in the DOM. bun's expect would format a found
 * happy-dom element in full, which takes seconds per failure; report a
 * short snippet instead.
 */
export function expectAbsent(element: Element | null): void {
  if (element !== null) throw new Error(`Expected no element, found: ${element.outerHTML.slice(0, 200)}`);
}

/** Assert an element is in the DOM, with a short failure message. */
export function expectPresent(element: Element | null): asserts element is Element {
  if (element === null) throw new Error("Expected an element, found none");
}

export async function waitForNoDialog() {
  await waitFor(() => expectAbsent(screen.queryByRole("dialog")));
}

/**
 * ResourceTable renders a table and a card list with the same rows (CSS picks
 * one); happy-dom applies no CSS, so both are in the DOM. Scope to the table.
 */
export function table(name: string) {
  return screen.getByRole("table", { name });
}

export async function findTable(name: string) {
  return screen.findByRole("table", { name });
}

/** Rows of a ResourceTable's table layout, header excluded, as text. */
export function rowTexts(name: string): string[] {
  const rows = within(table(name)).getAllByRole("row").slice(1);
  return rows.map((row) => row.textContent ?? "");
}

/** Open a row's "..." menu (table layout) and pick an item. */
export async function pickRowAction(
  user: ReturnType<typeof userEvent.setup>,
  tableName: string,
  rowLabel: string,
  action: string,
) {
  const trigger = within(table(tableName)).getByRole("button", { name: `Actions for ${rowLabel}` });
  await user.click(trigger);
  const item = await screen.findByRole("menuitem", { name: action });
  await user.click(item);
}

/** Pick an option of one of the dashboard's Select wrappers by its aria-label. */
export async function pickOption(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  option: string,
  container: HTMLElement = document.body,
) {
  const trigger = within(container).getByRole("button", { name: new RegExp(`^${label}`) });
  await user.click(trigger);
  const item = await screen.findByRole("option", { name: option });
  await user.click(item);
}
