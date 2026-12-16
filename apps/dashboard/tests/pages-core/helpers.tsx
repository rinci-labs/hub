/**
 * Shared setup for the page-level tests in this folder: a render wrapper with
 * the app's providers (fresh QueryClient without retries), a typed fake
 * ApiClient whose methods are bun mocks, sessions, and a fetch stub.
 */
import { expect, mock, type Mock } from "bun:test";
import { render, screen, waitFor, within, type RenderResult } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

import type {
  ApiClient,
  AuthSession,
  Tenant,
  TenantDomain,
  TenantInvitation,
  TenantMember,
  TenantProvider,
} from "@/api";
import { ConfirmProvider } from "@/components/kit";
import { TooltipProvider } from "@/components/ui/tooltip";

// ------------------------------------------------------------------ render

export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
}

export function renderPage(ui: ReactElement, queryClient = newQueryClient()) {
  const user = userEvent.setup({ delay: null });
  const result: RenderResult = render(
    <TooltipProvider>
      <QueryClientProvider client={queryClient}>
        <ConfirmProvider>{ui}</ConfirmProvider>
      </QueryClientProvider>
    </TooltipProvider>,
  );
  return { ...result, user, queryClient };
}

type User = ReturnType<typeof userEvent.setup>;

/** The open dialog with this accessible name (title). */
export async function findDialog(name: string | RegExp): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name });
}

/**
 * Wait until no dialog (or none with this name) is open. A closing Rinci UI
 * modal stays in the DOM with data-state="closed" while it animates out.
 * Throws a short error, so a failure does not print the whole element.
 */
export async function dialogsClosed(name?: string | RegExp): Promise<void> {
  await waitFor(() => {
    const open = screen
      .queryAllByRole("dialog", name ? { name } : {})
      .filter((dialog) => dialog.getAttribute("data-state") !== "closed");
    if (open.length > 0) throw new Error(`${open.length} dialog(s) still open`);
  });
}

/** Count of elements; keeps failure output small compared to printing nodes. */
export function count(elements: HTMLElement[] | HTMLElement | null): number {
  if (!elements) return 0;
  return Array.isArray(elements) ? elements.length : 1;
}

/**
 * ResourceTable renders a table and a card list (CSS picks one), so every row
 * menu exists twice. Open the first one and pick an item.
 */
export async function openRowMenu(user: User, rowLabel: string): Promise<void> {
  const [trigger] = screen.getAllByRole("button", { name: `Actions for ${rowLabel}` });
  await user.click(trigger!);
  await screen.findByRole("menu");
}

export async function chooseRowAction(user: User, rowLabel: string, action: string): Promise<void> {
  await openRowMenu(user, rowLabel);
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

export function menuItemDisabled(name: string): boolean {
  const item = screen.getByRole("menuitem", { name });
  return item.getAttribute("aria-disabled") === "true" || item.hasAttribute("disabled") || item.getAttribute("data-disabled") === "true";
}

/** Pick an option from one of the Rinci UI Select dropdowns. */
export async function chooseOption(user: User, selectName: string | RegExp, option: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: selectName }));
  await user.click(await screen.findByRole("option", { name: option }));
}

export async function optionLabels(user: User, selectName: string | RegExp): Promise<string[]> {
  await user.click(screen.getByRole("button", { name: selectName }));
  const listbox = await screen.findByRole("listbox");
  const labels = within(listbox)
    .getAllByRole("option")
    .map((option) => option.textContent?.trim() ?? "");
  await user.keyboard("{Escape}");
  return labels;
}

/** Answer the app-wide confirm modal. */
export async function confirmWith(user: User, title: string | RegExp, button: string): Promise<HTMLElement> {
  const dialog = await findDialog(title);
  await user.click(within(dialog).getByRole("button", { name: button }));
  return dialog;
}

// ------------------------------------------------------------------ data

export const iso = "2026-12-01T10:00:00.000Z";

export function makeSession(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    token: "",
    user: { id: "u-me", email: "me@acme.dev", name: "Me", role: "user" },
    scopes: ["user", "emails:send"],
    method: "session",
    tenant: { id: "t-1", slug: "acme", name: "Acme", role: "owner" },
    platformAdmin: false,
    ...overrides,
  };
}

export function makeTenant(overrides: Partial<Tenant> = {}): Tenant {
  return {
    id: "t-1",
    slug: "acme",
    name: "Acme",
    status: "active",
    settings: {},
    role: "owner",
    createdAt: iso,
    updatedAt: iso,
    ...overrides,
  };
}

export function makeDomain(overrides: Partial<TenantDomain> = {}): TenantDomain {
  return {
    id: "d-1",
    domain: "acme.dev",
    status: "pending",
    verifiedAt: null,
    createdAt: iso,
    verification: { type: "TXT", name: "_hub.acme.dev", value: "hub-verify=abc123" },
    ...overrides,
  };
}

export function makeProvider(overrides: Partial<TenantProvider> = {}): TenantProvider {
  return {
    id: "p-1",
    name: "primary-smtp",
    type: "smtp",
    priority: 0,
    enabled: true,
    config: { host: "smtp.acme.dev", port: 587, user: "mailer" },
    hasSecret: true,
    createdAt: iso,
    updatedAt: iso,
    ...overrides,
  };
}

export function makeMember(overrides: Partial<TenantMember> = {}): TenantMember {
  return {
    userId: "u-other",
    email: "ada@acme.dev",
    name: "Ada",
    status: "active",
    role: "member",
    apiKeyCount: 0,
    joinedAt: iso,
    lastSeenAt: null,
    ...overrides,
  };
}

export function makeInvitation(overrides: Partial<TenantInvitation> = {}): TenantInvitation {
  return {
    id: "inv-1",
    email: "new@acme.dev",
    role: "member",
    status: "pending",
    expiresAt: iso,
    createdAt: iso,
    ...overrides,
  };
}

// ------------------------------------------------------------------ fake client

type Methods<T> = {
  [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]: T[K];
};
type ApiMethods = Methods<ApiClient>;
export type FakeApi = { [K in keyof ApiMethods]: Mock<ApiMethods[K]> };

/** A fake ApiClient: every method a mock that resolves to an empty, well-formed answer. */
export function fakeApi(overrides: Partial<{ [K in keyof ApiMethods]: ApiMethods[K] }> = {}): {
  fake: FakeApi;
  client: ApiClient;
} {
  const defaults: { [K in keyof ApiMethods]: ApiMethods[K] } = {
    login: async () => {
      throw new Error("not stubbed");
    },
    me: async () => {
      throw new Error("not stubbed");
    },
    withToken: () => {
      throw new Error("not stubbed");
    },
    dashboard: async () => ({
      totals: { requests: 0, requests24h: 0, errors24h: 0, emails: 0, emails24h: 0, failedEmails24h: 0 },
      recentUsage: [],
    }),
    analytics: async () => ({
      range: { since: iso, until: iso },
      totals: {
        requests: 0,
        errors: 0,
        emails: 0,
        failedEmails: 0,
        activeUsers: 0,
        averageDurationMs: 0,
        failureRate: 0,
      },
      requestsByStatus: [],
      emailsByStatus: [],
      emailsByProvider: [],
      topRoutes: [],
    }),
    providers: async () => ({ order: [], providers: [] }),
    updateProviders: async () => ({ order: [], providers: [] }),
    registerUser: async () => {
      throw new Error("not stubbed");
    },
    users: async () => ({ users: [] }),
    apiKeys: async () => ({ apiKeys: [] }),
    revokeApiKey: async () => {
      throw new Error("not stubbed");
    },
    renewApiKey: async () => {
      throw new Error("not stubbed");
    },
    usage: async () => ({ usage: [] }),
    emailEvents: async () => ({ emailEvents: [] }),
    logs: async () => ({ logs: [] }),
    sendEmail: async () => ({ id: "em_1", queued: true as const }),
    tenants: async () => ({ tenants: [] }),
    createTenant: async () => makeTenant(),
    currentTenant: async () => makeTenant(),
    updateTenant: async () => makeTenant(),
    tenantMembers: async () => ({ members: [] }),
    addTenantMember: async () => makeMember(),
    updateTenantMember: async (userId, role) => ({ userId, role }),
    removeTenantMember: async () => ({ deleted: true as const }),
    tenantInvitations: async () => ({ invitations: [] }),
    inviteTenantMember: async () => makeInvitation(),
    cancelTenantInvitation: async () => ({ deleted: true as const }),
    tenantDomains: async () => ({ domains: [] }),
    addTenantDomain: async (domain) => makeDomain({ domain }),
    verifyTenantDomain: async () => makeDomain({ status: "verified", verifiedAt: iso }),
    removeTenantDomain: async () => ({ deleted: true as const }),
    tenantProviders: async () => ({ providers: [] }),
    createTenantProvider: async () => makeProvider(),
    updateTenantProvider: async () => makeProvider(),
    removeTenantProvider: async () => ({ deleted: true as const }),
    testTenantProvider: async (id) => ({
      ok: true as const,
      messageId: "msg-1",
      provider: { id, name: "primary-smtp", type: "smtp" as const },
      durationMs: 420,
    }),
    aiModels: async () => ({ defaultModel: null, providers: [] }),
    aiProviders: async () => ({ providers: [] }),
    createAiProvider: async () => {
      throw new Error("not stubbed");
    },
    updateAiProvider: async () => {
      throw new Error("not stubbed");
    },
    removeAiProvider: async () => ({ deleted: true as const }),
    aiChat: async () => {
      throw new Error("not stubbed");
    },
    aiStats: async () => ({
      days: 7,
      bucket: "day" as const,
      since: "2026-12-01T00:00:00.000Z",
      until: "2026-12-08T00:00:00.000Z",
      totals: {
        calls: 0,
        succeeded: 0,
        failed: 0,
        fallbacks: 0,
        streamed: 0,
        fromWorkflows: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        avgLatencyMs: null,
        p50LatencyMs: null,
        p95LatencyMs: null,
      },
      models: [],
      providers: [],
      series: [],
      errors: [],
    }),
    usageReport: async () => ({
      days: 30,
      rows: [],
      daily: [],
      aiTokens: { used: 0, limit: 0, resetAt: iso },
    }),
    serviceCatalog: async () => ({ services: [] }),
    serviceAccounts: async () => ({ accounts: [] }),
    createServiceAccount: async () => {
      throw new Error("not stubbed");
    },
    updateServiceAccount: async () => {
      throw new Error("not stubbed");
    },
    removeServiceAccount: async () => ({ deleted: true as const }),
    callService: async () => {
      throw new Error("not stubbed");
    },
    workflows: async () => ({ workflows: [] }),
    validateWorkflow: async () => ({ ok: true, errors: [], order: [] }),
    createWorkflow: async () => {
      throw new Error("not stubbed");
    },
    updateWorkflow: async () => {
      throw new Error("not stubbed");
    },
    removeWorkflow: async () => ({ deleted: true as const }),
    runWorkflow: async () => {
      throw new Error("not stubbed");
    },
    workflowRuns: async () => ({ runs: [] }),
    workflowRun: async () => {
      throw new Error("not stubbed");
    },
    cancelWorkflowRun: async () => ({ cancelled: true }),
    resendEmailEvent: async (id) => ({ queued: true as const, sourceEventId: id }),
    emailTemplates: async () => ({ templates: [] }),
    emailTemplate: async () => {
      throw new Error("not stubbed");
    },
    createEmailTemplate: async () => {
      throw new Error("not stubbed");
    },
    updateEmailTemplate: async () => {
      throw new Error("not stubbed");
    },
    removeEmailTemplate: async () => ({ deleted: true as const }),
    duplicateEmailTemplate: async () => {
      throw new Error("not stubbed");
    },
    renderEmailTemplate: async () => ({ subject: "", html: "", text: "", missing: [] }),
    previewEmailTemplate: async () => ({ subject: "", html: "", text: "", missing: [] }),
    templateLibrary: async () => ({ templates: [] }),
    moveEmailTemplate: async () => {
      throw new Error("not stubbed");
    },
    templateFolders: async () => ({ folders: [] }),
    createTemplateFolder: async () => {
      throw new Error("not stubbed");
    },
    renameTemplateFolder: async () => {
      throw new Error("not stubbed");
    },
    removeTemplateFolder: async () => ({ deleted: true as const }),
    copyLibraryTemplate: async () => {
      throw new Error("not stubbed");
    },
    authSettings: async () => {
      throw new Error("not stubbed");
    },
    brandingSettings: async () => ({ branding: {}, updatedAt: null }),
    updateBrandingSettings: async () => ({ branding: {}, updatedAt: null }),
    updateAuthSettings: async () => {
      throw new Error("not stubbed");
    },
    authConfig: async () => ({
      appName: "Hub",
      methods: { emailPassword: true, google: false, github: false },
      signUp: true,
      needsSetup: false,
      firstUserBecomesAdmin: false,
      requireEmailVerification: false,
      allowedEmailDomains: [],
      twoFactor: true,
      keySignIn: true,
      turnstileSiteKey: null,
    }),
  };
  const fake = {} as Record<string, Mock<(...args: never[]) => unknown>>;
  for (const [name, impl] of Object.entries({ ...defaults, ...overrides })) {
    fake[name] = mock(impl as (...args: never[]) => unknown);
  }
  return { fake: fake as unknown as FakeApi, client: fake as unknown as ApiClient };
}

// ------------------------------------------------------------------ fetch

export type FetchCall = { method: string; url: string; body: unknown };
export type FetchHandler = (call: FetchCall) => Response | Promise<Response> | undefined;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

type HappyDomRequest = { url: string; method: string; text(): Promise<string> };
type FetchInterceptor = {
  beforeAsyncRequest?: (context: { request: HappyDomRequest; window: typeof window }) => Promise<unknown>;
};
type HappyDomWindow = typeof window & {
  happyDOM?: { settings: { fetch: { interceptor: FetchInterceptor | null } } };
};

function parseBody(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Answer every HTTP request of one test from `handler`; unhandled requests get
 * a 404 and nothing reaches the network. Call `restore()` afterwards.
 *
 * Two doors are covered: `globalThis.fetch` (ky builds its client per call and
 * reads it then) and happy-dom's fetch interceptor, because the Better Auth
 * client keeps the `fetch` it saw when src/auth-client.ts was first imported,
 * which is happy-dom's own fetch.
 */
export function stubFetch(handler: FetchHandler) {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];
  const answer = async (call: FetchCall): Promise<Response> => {
    calls.push(call);
    return (await handler(call)) ?? json({ message: "Not found" }, 404);
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = request ? request.url : String(input);
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    let raw: string | null = null;
    if (typeof init?.body === "string") raw = init.body;
    else if (request && method !== "GET" && method !== "HEAD") raw = await request.clone().text();
    return answer({ method, url, body: parseBody(raw) });
  }) as typeof fetch;

  const settings = (window as HappyDomWindow).happyDOM?.settings.fetch;
  const previousInterceptor = settings?.interceptor ?? null;
  if (settings) {
    settings.interceptor = {
      async beforeAsyncRequest({ request, window: frame }) {
        const method = request.method.toUpperCase();
        const raw = method === "GET" || method === "HEAD" ? null : await request.text();
        const response = await answer({ method, url: request.url, body: parseBody(raw) });
        const headers: Record<string, string> = {};
        response.headers.forEach((value, name) => {
          headers[name] = value;
        });
        // happy-dom only accepts its own Response class from an interceptor.
        return new frame.Response(await response.text(), { status: response.status, headers });
      },
    };
  }

  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
      if (settings) settings.interceptor = previousInterceptor;
    },
  };
}

/**
 * Pick a value in a list's filter menu (TableFilters): open the dashed button
 * named `label` and choose `option`.
 */
export async function pickFilter(user: User, label: string, option: string): Promise<void> {
  const trigger = screen.getByRole("button", { name: new RegExp(`^${label}(: .*)?$`) });
  await user.click(trigger);
  const item = await screen.findByRole("menuitemradio", { name: option });
  await user.click(item);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}
