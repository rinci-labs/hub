/**
 * src/main.tsx renders <App /> into #root as a side effect of being imported.
 * The test lets that happen once, with react-dom's createRoot swapped for one
 * that hands back the element instead of rendering it, then renders that
 * element with Testing Library for each route.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from "bun:test";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";

import type { AuthResponse } from "@/api";
import { applyBranding, defaultBranding, parseBranding } from "@/branding";
import { tokenKey } from "@/session";
import { json, stubFetch, type FetchCall, type FetchHandler } from "./helpers";

let app: ReactElement | null = null;
// One fetch stub for the whole file, so a request that is still in flight when
// a test ends (the session check runs in the background) never reaches the
// network. Each test swaps the handler.
let handler: FetchHandler = () => undefined;
let calls: FetchCall[] = [];
let restoreFetch: (() => void) | null = null;

const path = (call: FetchCall) => new URL(call.url).pathname;

beforeAll(async () => {
  const real = await import("react-dom/client");
  mock.module("react-dom/client", () => ({
    ...real,
    createRoot: (container: Element | DocumentFragment, options?: Parameters<typeof real.createRoot>[1]) => {
      if (container instanceof HTMLElement && container.id === "root") {
        return {
          render: (element: ReactElement) => {
            app = element;
          },
          unmount() {},
        };
      }
      return real.createRoot(container, options);
    },
  }));
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  const stub = stubFetch((call) => handler(call));
  calls = stub.calls;
  restoreFetch = stub.restore;
  try {
    await import("@/main");
    await waitFor(() => {
      if (!app) throw new Error("main.tsx has not rendered yet");
    });
  } finally {
    root.remove();
    mock.module("react-dom/client", () => real);
  }
});

afterEach(async () => {
  handler = () => undefined;
  applyBranding(defaultBranding);
  (await import("@/providers")).queryClient.clear();
});

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  restoreFetch?.();
  applyBranding(defaultBranding);
});

const meResponse: AuthResponse = {
  user: { id: "u-1", email: "ada@acme.dev", name: "Ada", role: "user" },
  auth: { method: "api_key", provider: "internal", scopes: ["user"] },
  tenant: { id: "t-1", slug: "acme", name: "Acme", role: "owner" },
  platformAdmin: false,
};

/** Signed out unless `signedIn`: then a stored API key loads `meResponse`. */
function renderApp(hash: string, { signedIn = false }: { signedIn?: boolean } = {}) {
  window.location.hash = hash;
  if (signedIn) sessionStorage.setItem(tokenKey, "hub_stored_token_123");
  calls.length = 0;
  handler = (call) => {
    const p = path(call);
    if (p.endsWith("/get-session")) return json(null);
    if (p.endsWith("/api/auth/me")) return signedIn ? json(meResponse) : json({ error: { message: "Unauthorized" } }, 401);
    if (p.endsWith("/api/tenants")) return json({ tenants: [] });
    if (p.endsWith("/api/emails/providers")) return json({ order: [], providers: [] });
    if (p.endsWith("/sign-out")) return json({ success: true });
    return undefined;
  };
  if (!app) throw new Error("main.tsx did not render");
  const user = userEvent.setup({ delay: null });
  return { ...render(app), user, calls };
}

describe("main.tsx routing", () => {
  it("captured the app from main.tsx", () => {
    expect(app).toBeTruthy();
  });

  it("shows the public landing page at the root without waiting for the session", async () => {
    renderApp("");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(defaultBranding.landing.headline);
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    // Still the landing page once the (signed-out) session check is done.
    await waitFor(() => expect(document.title).toBe("Rinci Hub"));
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
  });

  it("routes #/docs to the docs, signed out", async () => {
    renderApp("#/docs");
    expect(await screen.findByRole("navigation", { name: "Documentation" })).toBeTruthy();
    expect(screen.queryAllByRole("navigation", { name: "Main" }).length).toBe(0);
  });

  it("routes #/sign-in to the sign-in page", async () => {
    renderApp("#/sign-in");
    expect(await screen.findByRole("region", { name: "Sign in" })).toBeTruthy();
  });

  it("sends signed-out dashboard links to sign-in", async () => {
    renderApp("#/settings");
    expect(await screen.findByRole("region", { name: "Sign in" })).toBeTruthy();
  });

  it("moves from the landing page to sign-in when the hash changes", async () => {
    renderApp("");
    await waitFor(() => expect(document.title).toBe("Rinci Hub"));
    window.location.hash = "#/sign-in";
    expect(await screen.findByRole("region", { name: "Sign in" })).toBeTruthy();
  });

  it("shows sign-in instead of the landing page when branding turns it off", async () => {
    applyBranding(parseBranding({ landing: { enabled: false } }));
    renderApp("");
    expect(screen.queryAllByRole("navigation", { name: "Main" }).length).toBe(0);
    expect(await screen.findByRole("region", { name: "Sign in" })).toBeTruthy();
  });

  it("routes #/reset-password and #/invite/<id>", async () => {
    const first = renderApp("#/reset-password");
    expect(await screen.findByRole("heading", { level: 1, name: "Set a new password" })).toBeTruthy();
    first.unmount();

    renderApp("#/invite/inv-42");
    expect(await screen.findByRole("heading", { level: 1, name: "Join a tenant" })).toBeTruthy();
  });

  it("routes a signed-in user to the dashboard, docs stay reachable", async () => {
    const { calls } = renderApp("#/settings", { signedIn: true });
    const nav = await screen.findByRole("navigation", { name: "Dashboard" });
    expect(within(nav).getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
    const me = calls.find((call) => path(call).endsWith("/api/auth/me"));
    expect(me).toBeTruthy();

    window.location.hash = "#/docs";
    expect(await screen.findByRole("navigation", { name: "Documentation" })).toBeTruthy();
  });

  it("shows the dashboard instead of the landing page at the root when signed in", async () => {
    renderApp("", { signedIn: true });
    expect(await screen.findByRole("navigation", { name: "Dashboard" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).toBeTruthy();
  });

  it("signs out to the sign-in page", async () => {
    const { user, calls } = renderApp("#/settings", { signedIn: true });
    await screen.findByRole("navigation", { name: "Dashboard" });
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("region", { name: "Sign in" })).toBeTruthy();
    expect(window.location.hash).toBe("#/sign-in");
    expect(sessionStorage.getItem(tokenKey)).toBeNull();
    expect(calls.some((call) => path(call).endsWith("/sign-out"))).toBe(true);
  });
});
