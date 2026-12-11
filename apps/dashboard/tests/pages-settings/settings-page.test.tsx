import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { screen } from "@testing-library/react";

import { api, type AuthSession, type AuthSettings } from "@/api";
import { Dashboard } from "@/dashboard-app";
import { fakeApi, json, makeSession, renderPage, stubFetch } from "../pages-core/helpers";
import { quietQueryErrors } from "../pages-build/render-page";

quietQueryErrors();

const settings: AuthSettings = {
  emailPassword: true,
  signUp: true,
  google: false,
  github: false,
  requireEmailVerification: false,
  allowedEmailDomains: [],
  blockLeakedPasswords: false,
  turnstile: false,
  twoFactor: true,
  keySignIn: true,
};

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

function renderSettingsPage(session: AuthSession) {
  window.location.hash = "#/settings";
  const { fake, client } = fakeApi({
    authSettings: async () => ({
      settings,
      effective: settings,
      integrations: { google: false, github: false, turnstile: false },
      defaults: settings,
    }),
  });
  const spy = spyOn(api, "withToken").mockImplementation(() => client);
  const stub = stubFetch(({ url }) =>
    url.includes("/api/identity/get-session")
      ? json({ session: { id: "s" }, user: { id: "u-me", twoFactorEnabled: false } })
      : undefined,
  );
  cleanups.push(() => spy.mockRestore(), stub.restore);
  renderPage(<Dashboard onLogout={mock(() => {})} onSessionChange={mock(() => {})} session={session} />);
  return { fake };
}

describe("Settings page sign-in sections", () => {
  it("shows Sign-in settings and Account security to a platform admin", async () => {
    const { fake } = renderSettingsPage(makeSession({ platformAdmin: true }));
    expect(await screen.findByText("Sign-in")).toBeTruthy();
    expect(await screen.findByRole("switch", { name: "Email and password" })).toBeTruthy();
    expect(await screen.findByText("Account security")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeTruthy();
    expect(fake.authSettings).toHaveBeenCalled();
  });

  it("shows only Account security to a tenant owner who is not a platform admin", async () => {
    const { fake } = renderSettingsPage(makeSession());
    expect(await screen.findByText("Account security")).toBeTruthy();
    expect(screen.queryByText("Sign-in")).toBeNull();
    expect(fake.authSettings).not.toHaveBeenCalled();
  });

  it("hides Account security from an API-key session", async () => {
    renderSettingsPage(makeSession({ method: "api_key", token: "hub_key" }));
    expect(await screen.findByText("Access")).toBeTruthy();
    expect(screen.queryByText("Account security")).toBeNull();
  });
});
