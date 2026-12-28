/**
 * The sign-in pages follow the install's sign-in settings
 * (`GET /api/auth/config`): which methods show, whether sign-up is open,
 * allowed domains, first-run setup and the two-factor step.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthResponse, AuthSession } from "@/api";
import { fallbackAuthConfig, fetchAuthConfig, parseAuthConfig, type AuthConfig } from "@/auth-config";
import { InvitePage, SignedOutPage, SignInPage } from "@/dashboard/auth-pages";
import { tokenKey } from "@/session-probe";
import { makeAuthConfig, path } from "./auth-helpers";
import { count, json, renderPage, stubFetch, type FetchHandler } from "./helpers";

let restoreFetch: (() => void) | null = null;

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  window.history.replaceState(null, "", "/");
});

function useFetch(handler: FetchHandler) {
  const stub = stubFetch(handler);
  restoreFetch = stub.restore;
  return stub.calls;
}

const meResponse: AuthResponse = {
  user: { id: "u-1", email: "ada@acme.dev", name: "Ada", role: "admin" },
  auth: { method: "session", provider: "better-auth", scopes: ["user"] },
  tenant: { id: "t-1", slug: "acme", name: "Acme", role: "owner" },
  platformAdmin: true,
};

function renderSignIn(config: AuthConfig, props: Partial<Parameters<typeof SignInPage>[0]> = {}) {
  const onLogin = mock((_session: AuthSession) => {});
  const utils = renderPage(<SignInPage config={config} onLogin={onLogin} {...props} />);
  return { ...utils, onLogin };
}

function card(name = "Sign in") {
  return screen.getByRole("region", { name });
}

describe("auth config", () => {
  it("reads the public config and keeps the fallback for anything malformed", async () => {
    const calls = useFetch((call) =>
      path(call) === "/api/auth/config"
        ? json({
            appName: "Acme Hub",
            methods: { emailPassword: false, google: true, github: "yes" },
            signUp: false,
            needsSetup: true,
            firstUserBecomesAdmin: true,
            requireEmailVerification: false,
            allowedEmailDomains: ["acme.dev", 3, ""],
            twoFactor: true,
            keySignIn: true,
            turnstileSiteKey: " 0x4AAA ",
          })
        : undefined,
    );
    const config = await fetchAuthConfig();
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
    expect(config).toEqual({
      appName: "Acme Hub",
      methods: { emailPassword: false, google: true, github: true },
      signUp: false,
      needsSetup: true,
      firstUserBecomesAdmin: true,
      requireEmailVerification: false,
      allowedEmailDomains: ["acme.dev"],
      twoFactor: true,
      keySignIn: true,
      turnstileSiteKey: "0x4AAA",
    });
  });

  it("falls back to email and password with open sign-up when the endpoint fails", async () => {
    useFetch(() => json({ message: "Not found" }, 404));
    expect(await fetchAuthConfig()).toEqual(fallbackAuthConfig);
    restoreFetch?.();
    useFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    const config = await fetchAuthConfig();
    expect(config.methods.emailPassword).toBe(true);
    expect(config.signUp).toBe(true);
    expect(config.turnstileSiteKey).toBeNull();
    expect(parseAuthConfig("nonsense")).toEqual(fallbackAuthConfig);
  });

  it("loads the config itself when none is given", async () => {
    const calls = useFetch((call) =>
      path(call) === "/api/auth/config"
        ? json(makeAuthConfig({ methods: { emailPassword: true, google: false, github: false } }))
        : undefined,
    );
    renderPage(<SignInPage onLogin={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe("Loading sign-in options");
    expect(await screen.findByText("Sign in with your email.")).toBeTruthy();
    expect(count(screen.queryByRole("button", { name: "Continue with Google" }))).toBe(0);
    expect(calls.filter((call) => path(call) === "/api/auth/config").length).toBe(1);
  });
});

describe("SignInPage with install settings", () => {
  it("hides the email form when email and password sign-in is off", () => {
    useFetch(() => undefined);
    renderSignIn(makeAuthConfig({ methods: { emailPassword: false, google: true, github: true } }));
    const region = card();
    expect(within(region).getByText("Sign in with Google or GitHub.")).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Continue with Google" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Continue with GitHub" })).toBeTruthy();
    expect(count(within(region).queryByLabelText("Email"))).toBe(0);
    expect(count(within(region).queryByLabelText("Password"))).toBe(0);
    expect(count(within(region).queryByText("or with email"))).toBe(0);
    // The API key sign-in does not depend on the email form.
    expect(within(region).getByRole("button", { name: /Use an API key or service key/ })).toBeTruthy();
  });

  it("hides the API key and service key sign-in when keySignIn is off", () => {
    useFetch(() => undefined);
    renderSignIn(makeAuthConfig({ keySignIn: false }));
    const region = card();
    expect(count(within(region).queryByRole("button", { name: /Use an API key or service key/ }))).toBe(0);
    // Email sign-in is unaffected.
    expect(within(region).getByLabelText("Email")).toBeTruthy();
  });

  it("offers social sign-up only when email and password is off", async () => {
    useFetch(() => undefined);
    const { user } = renderSignIn(makeAuthConfig({ methods: { emailPassword: false, google: false, github: true } }));
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    const region = card("Create account");
    expect(within(region).getByText("Create an account with GitHub.")).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Continue with GitHub" })).toBeTruthy();
    expect(count(within(region).queryByLabelText("Name"))).toBe(0);
  });

  it("shows only the social buttons that are on", () => {
    useFetch(() => undefined);
    const { unmount } = renderSignIn(makeAuthConfig({ methods: { emailPassword: true, google: true, github: false } }));
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeTruthy();
    expect(count(screen.queryByRole("button", { name: "Continue with GitHub" }))).toBe(0);
    expect(screen.getByText("Sign in with your email or Google.")).toBeTruthy();
    unmount();

    renderSignIn(makeAuthConfig({ methods: { emailPassword: true, google: false, github: false } }));
    expect(count(screen.queryByRole("button", { name: /Continue with/ }))).toBe(0);
    expect(count(screen.queryByText("or with email"))).toBe(0);
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByText("Sign in with your email.")).toBeTruthy();
  });

  it("says sign-up is closed instead of offering to create an account", () => {
    useFetch(() => undefined);
    renderSignIn(makeAuthConfig({ signUp: false }));
    expect(count(screen.queryByRole("button", { name: "Create an account" }))).toBe(0);
    expect(screen.getByText("Sign-up is closed. Ask an admin for an invitation.")).toBeTruthy();
  });

  it("keeps sign-up on invitation links even when sign-up is closed", async () => {
    useFetch((call) => (path(call) === "/api/auth/config" ? json(makeAuthConfig({ signUp: false })) : undefined));
    renderPage(<InvitePage invitationId="inv-1" onSession={() => {}} onSignOut={() => {}} session={null} />);
    expect(await screen.findByRole("button", { name: "Create an account" })).toBeTruthy();
    expect(count(screen.queryByText("Sign-up is closed. Ask an admin for an invitation."))).toBe(0);
  });

  it("shows the allowed email domains on sign-up", async () => {
    useFetch(() => undefined);
    const { user } = renderSignIn(makeAuthConfig({ allowedEmailDomains: ["acme.dev", "acme.io", "example.org"] }));
    // Not on the sign-in form.
    expect(count(screen.queryByText(/Use an email address at/))).toBe(0);
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    const hint = screen.getByText("Use an email address at acme.dev, acme.io or example.org.");
    expect(screen.getByLabelText("Email").getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("shows no domain hint when any domain may sign up", async () => {
    useFetch(() => undefined);
    const { user } = renderSignIn(makeAuthConfig());
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    expect(count(screen.queryByText(/Use an email address at/))).toBe(0);
    expect(screen.getByLabelText("Email").hasAttribute("aria-describedby")).toBe(false);
  });

  it("shows the server's refusal of a closed sign-up or a domain", async () => {
    useFetch((call) =>
      path(call).endsWith("/sign-up/email")
        ? json({ message: "Accounts for this email domain are not allowed here" }, 403)
        : undefined,
    );
    const { user } = renderSignIn(makeAuthConfig({ allowedEmailDomains: ["acme.dev"] }));
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    await user.type(screen.getByLabelText("Name"), "Eve");
    await user.type(screen.getByLabelText("Email"), "eve@elsewhere.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Accounts for this email domain are not allowed here")).toBeTruthy();
  });

  it("signs the new account in when email verification is off", async () => {
    sessionStorage.setItem(tokenKey, "old-token");
    useFetch((call) => {
      if (path(call).endsWith("/sign-up/email")) return json({ token: "session-token", user: { id: "u-2" } });
      if (path(call).endsWith("/api/auth/me")) return json(meResponse);
      return undefined;
    });
    const { user, onLogin } = renderSignIn(makeAuthConfig({ requireEmailVerification: false }));
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    expect(screen.getByText("Choose a name, email and password.")).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), "Grace");
    await user.type(screen.getByLabelText("Email"), "grace@acme.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(onLogin.mock.calls[0]![0]).toMatchObject({ method: "session", user: { email: "ada@acme.dev" } });
    expect(sessionStorage.getItem(tokenKey)).toBeNull();
    expect(count(screen.queryByText(/Check your email/))).toBe(0);
  });
});

describe("first-run setup", () => {
  function renderSignedOut(config: AuthConfig, extra: FetchHandler = () => undefined) {
    const calls = useFetch((call) => (path(call) === "/api/auth/config" ? json(config) : extra(call)));
    const onLogin = mock((_session: AuthSession) => {});
    return { ...renderPage(<SignedOutPage onLogin={onLogin} />), onLogin, calls };
  }

  it("shows the sign-in card once accounts exist", async () => {
    renderSignedOut(makeAuthConfig());
    expect(await screen.findByRole("button", { name: "Create an account" })).toBeTruthy();
    expect(card()).toBeTruthy();
    expect(count(screen.queryByRole("heading", { name: "Create the admin account" }))).toBe(0);
  });

  it("asks for the admin account on a fresh install and signs it in", async () => {
    const { user, onLogin, calls } = renderSignedOut(
      makeAuthConfig({
        needsSetup: true,
        firstUserBecomesAdmin: true,
        signUp: true,
        requireEmailVerification: false,
        methods: { emailPassword: true, google: true, github: true },
      }),
      (call) => {
        if (path(call).endsWith("/sign-up/email")) return json({ token: "session-token", user: { id: "u-1" } });
        if (path(call).endsWith("/api/auth/me")) return json(meResponse);
        return undefined;
      },
    );
    const region = await screen.findByRole("region", { name: "Set up" });
    expect(within(region).getByRole("heading", { level: 1, name: "Create the admin account" })).toBeTruthy();
    expect(within(region).getByText(/This first account becomes the admin and manages this install./)).toBeTruthy();
    // Setup is the sign-up form only: no social buttons, no sign-in links.
    expect(count(within(region).queryByRole("button", { name: /Continue with/ }))).toBe(0);
    expect(count(within(region).queryByRole("button", { name: /Use an API key/ }))).toBe(0);

    await user.type(screen.getByLabelText("Name"), "Ada");
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(onLogin.mock.calls[0]![0]).toMatchObject({ platformAdmin: true });
    expect(calls.find((call) => path(call).endsWith("/sign-up/email"))?.body).toMatchObject({
      name: "Ada",
      email: "ada@acme.dev",
      password: "a-long-password",
    });
  });

  it("does not promise admin access when the first account is not promoted", async () => {
    renderSignedOut(makeAuthConfig({ needsSetup: true, firstUserBecomesAdmin: false }));
    expect(await screen.findByRole("heading", { level: 1, name: "Create the first account" })).toBeTruthy();
    expect(screen.getByText(/no admin access until an operator grants it on the server/)).toBeTruthy();
    expect(count(screen.queryByText(/becomes the admin/))).toBe(0);
  });

  it("asks to check the email when verification is on, then moves to sign-in", async () => {
    let created = false;
    const calls = useFetch((call) => {
      if (path(call) === "/api/auth/config") return json(makeAuthConfig({ needsSetup: !created }));
      if (path(call).endsWith("/sign-up/email")) {
        created = true;
        return json({ token: null, user: { id: "u-1" } });
      }
      return undefined;
    });
    const onLogin = mock((_session: AuthSession) => {});
    const { user } = renderPage(<SignedOutPage onLogin={onLogin} />);
    await screen.findByRole("heading", { level: 1, name: "Create the first account" });
    await user.type(screen.getByLabelText("Name"), "Ada");
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText(/Check your email to verify your account. We sent a link to ada@acme.dev/)).toBeTruthy();
    expect(onLogin).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Go to sign in" }));
    expect(await screen.findByRole("region", { name: "Sign in" })).toBeTruthy();
    await waitFor(() => expect(calls.filter((call) => path(call) === "/api/auth/config").length).toBe(2));
  });

  it("shows a setup error from the server", async () => {
    const { user } = renderSignedOut(makeAuthConfig({ needsSetup: true }), (call) =>
      path(call).endsWith("/sign-up/email") ? json({ message: "Password too short" }, 400) : undefined,
    );
    await screen.findByRole("heading", { level: 1, name: "Create the first account" });
    await user.type(screen.getByLabelText("Name"), "Ada");
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Password too short")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Create the first account" })).toBeTruthy();
  });
});

describe("two-factor sign-in", () => {
  /** Sign in with a password; the server answers that a second step is needed. */
  async function reachTwoFactor(extra: FetchHandler = () => undefined) {
    const calls = useFetch((call) => {
      if (path(call).endsWith("/sign-in/email")) return json({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
      return extra(call);
    });
    const utils = renderSignIn(makeAuthConfig({ twoFactor: true }));
    await utils.user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await utils.user.type(screen.getByLabelText("Password"), "right-password");
    await utils.user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("region", { name: "Two-factor sign-in" });
    return { ...utils, calls };
  }

  it("asks for the authenticator code and signs in", async () => {
    const { user, onLogin, calls } = await reachTwoFactor((call) => {
      if (path(call).endsWith("/two-factor/verify-totp")) return json({ token: "t", user: { id: "u-1" } });
      if (path(call).endsWith("/api/auth/me")) return json(meResponse);
      return undefined;
    });
    expect(onLogin).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "Enter your code" })).toBeTruthy();
    const input = screen.getByLabelText("Authentication code") as HTMLInputElement;
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");
    expect(input.getAttribute("inputmode")).toBe("numeric");
    const verify = screen.getByRole("button", { name: "Verify" });
    // Digits only, six of them.
    await user.type(input, "12a34");
    expect(input.value).toBe("1234");
    expect(verify.hasAttribute("disabled")).toBe(true);
    await user.type(input, "5678");
    expect(input.value).toBe("123456");
    expect(verify.hasAttribute("disabled")).toBe(false);
    await user.click(screen.getByRole("checkbox", { name: "Trust this device for 30 days" }));
    await user.click(verify);
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(calls.find((call) => path(call).endsWith("/two-factor/verify-totp"))?.body).toEqual({
      code: "123456",
      trustDevice: true,
    });
  });

  it("shows a wrong-code error and stays on the step", async () => {
    const { user, onLogin } = await reachTwoFactor((call) =>
      path(call).endsWith("/two-factor/verify-totp") ? json({ message: "Invalid code", code: "INVALID_CODE" }, 401) : undefined,
    );
    await user.type(screen.getByLabelText("Authentication code"), "000000");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("Invalid code")).toBeTruthy();
    expect(onLogin).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Two-factor sign-in" })).toBeTruthy();
  });

  it("accepts a backup code instead", async () => {
    const { user, onLogin, calls } = await reachTwoFactor((call) => {
      if (path(call).endsWith("/two-factor/verify-backup-code")) return json({ token: "t", user: { id: "u-1" } });
      if (path(call).endsWith("/api/auth/me")) return json(meResponse);
      return undefined;
    });
    await user.type(screen.getByLabelText("Authentication code"), "12");
    await user.click(screen.getByRole("button", { name: "Use a backup code" }));
    const input = screen.getByLabelText("Backup code") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.getAttribute("autocomplete")).toBe("off");
    await user.type(input, "abcde-12345");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(calls.find((call) => path(call).endsWith("/two-factor/verify-backup-code"))?.body).toEqual({
      code: "abcde-12345",
      trustDevice: false,
    });
    expect(calls.some((call) => path(call).endsWith("/two-factor/verify-totp"))).toBe(false);
  });

  it("shows a backup code error, switches back, and returns to sign-in", async () => {
    const { user } = await reachTwoFactor((call) =>
      path(call).endsWith("/two-factor/verify-backup-code") ? json({ message: "Invalid backup code" }, 401) : undefined,
    );
    await user.click(screen.getByRole("button", { name: "Use a backup code" }));
    await user.type(screen.getByLabelText("Backup code"), "used-code");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("Invalid backup code")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use your authenticator app" }));
    expect(screen.getByLabelText("Authentication code")).toBeTruthy();
    expect(count(screen.queryByText("Invalid backup code"))).toBe(0);
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("region", { name: "Sign in" })).toBeTruthy();
  });
});
