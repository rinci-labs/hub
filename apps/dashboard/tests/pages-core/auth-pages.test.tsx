import { afterEach, describe, expect, it, mock } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthResponse, AuthSession } from "@/api";
import { InvitePage, ResetPasswordPage, SignInPage } from "@/dashboard/auth-pages";
import { tenantKey } from "@/session";
import { tokenKey } from "@/session-probe";
import { makeAuthConfig } from "./auth-helpers";
import { count, json, makeSession, renderPage, stubFetch, type FetchCall, type FetchHandler } from "./helpers";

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

const path = (call: FetchCall) => new URL(call.url).pathname;

const meResponse: AuthResponse = {
  user: { id: "u-1", email: "ada@acme.dev", name: "Ada", role: "user" },
  auth: { method: "session", provider: "better-auth", scopes: ["user"] },
  tenant: { id: "t-1", slug: "acme", name: "Acme", role: "owner" },
  platformAdmin: false,
};

/** The sign-in page with every method on (as before the install settings existed). */
function renderSignIn(props: Partial<Parameters<typeof SignInPage>[0]> = {}) {
  const onLogin = mock((_session: AuthSession) => {});
  const utils = renderPage(<SignInPage config={makeAuthConfig()} onLogin={onLogin} {...props} />);
  return { ...utils, onLogin };
}

describe("SignInPage", () => {
  it("renders the sign-in card without the old marketing list", () => {
    useFetch(() => undefined);
    renderSignIn();
    const card = screen.getByRole("region", { name: "Sign in" });
    expect(within(card).getByRole("heading", { level: 1, name: "Rinci Hub" })).toBeTruthy();
    expect(within(card).getByText("Sign in with your email, Google or GitHub.")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Continue with Google" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Continue with GitHub" })).toBeTruthy();
    expect(within(card).getByLabelText("Email")).toBeTruthy();
    expect(within(card).getByLabelText("Password")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Rinci Hub home" }).getAttribute("href")).toBe("#/");
    // The page is only the card: no feature list beside or inside it.
    expect(count(screen.queryAllByRole("list"))).toBe(0);
    expect(count(screen.queryAllByRole("listitem"))).toBe(0);
  });

  it("uses a custom title and description when given", () => {
    useFetch(() => undefined);
    renderSignIn({ title: "Join a tenant", description: "Use the invited address." });
    expect(screen.getByRole("heading", { level: 1, name: "Join a tenant" })).toBeTruthy();
    expect(screen.getByText("Use the invited address.")).toBeTruthy();
  });

  it("shows the server error when sign-in fails", async () => {
    const calls = useFetch((call) =>
      path(call).endsWith("/sign-in/email") ? json({ message: "Invalid email or password" }, 401) : undefined,
    );
    const { user, onLogin } = renderSignIn();
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Invalid email or password")).toBeTruthy();
    expect(onLogin).not.toHaveBeenCalled();
    const signIn = calls.find((call) => path(call).endsWith("/sign-in/email"));
    expect(signIn?.body).toMatchObject({ email: "ada@acme.dev", password: "wrong-password" });
  });

  it("says that the API is not answering when sign-in gets no answer", async () => {
    for (const outage of [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => new Response("<html>error 1033</html>", { status: 530, headers: { "content-type": "text/html" } }),
    ]) {
      useFetch(outage);
      const { user, unmount } = renderSignIn();
      await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
      await user.type(screen.getByLabelText("Password"), "right-password");
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      expect(await screen.findByText(/is not answering. Try again in a moment/)).toBeTruthy();
      unmount();
      restoreFetch?.();
    }
  });

  it("shows field errors for an invalid email and an empty password", async () => {
    useFetch(() => undefined);
    const { user } = renderSignIn();
    await user.type(screen.getByLabelText("Email"), "not-an-email");
    expect(await screen.findByText("Enter a valid email.")).toBeTruthy();
    await user.type(screen.getByLabelText("Password"), "x");
    await user.clear(screen.getByLabelText("Password"));
    expect(await screen.findByText("Enter your password.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled")).toBe(true);
  });

  it("asks unverified users to verify and can resend the link", async () => {
    const calls = useFetch((call) => {
      if (path(call).endsWith("/sign-in/email")) return json({ message: "Email not verified" }, 403);
      if (path(call).endsWith("/send-verification-email")) return json({ status: true });
      return undefined;
    });
    const { user } = renderSignIn();
    await user.type(screen.getByLabelText("Email"), "new@acme.dev");
    await user.type(screen.getByLabelText("Password"), "long-enough-pw");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/Verify your email first. We sent a link to new@acme.dev/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Resend verification email" }));
    expect(await screen.findByText("A new verification link is on its way.")).toBeTruthy();
    expect(calls.find((call) => path(call).endsWith("/send-verification-email"))?.body).toMatchObject({
      email: "new@acme.dev",
    });
  });

  it("loads the account after a successful sign-in", async () => {
    sessionStorage.setItem(tokenKey, "old-token");
    useFetch((call) => {
      if (path(call).endsWith("/sign-in/email")) return json({ redirect: false, token: "t", user: { id: "u-1" } });
      if (path(call).endsWith("/api/auth/me")) return json(meResponse);
      return undefined;
    });
    const { user, onLogin } = renderSignIn();
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "right-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(onLogin.mock.calls[0]![0]).toMatchObject({ token: "", method: "session", user: { email: "ada@acme.dev" } });
    expect(sessionStorage.getItem(tokenKey)).toBeNull();
    expect(sessionStorage.getItem(tenantKey)).toBe("acme");
  });

  it("shows a callback error from the address bar and clears it", () => {
    useFetch(() => undefined);
    window.history.replaceState(null, "", "/?error=TOKEN_EXPIRED#/sign-in");
    renderSignIn();
    expect(screen.getByText("This link has expired. Request a new one.")).toBeTruthy();
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#/sign-in");
  });

  it("explains a refused social sign-in and leaves nothing in the address bar", () => {
    useFetch(() => undefined);
    window.history.replaceState(null, "", "/?error=SIGN_UP_CLOSED&error_description=closed#/sign-in");
    renderSignIn();
    expect(screen.getByText("No account here uses this email address. Ask an admin for an invitation.")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("shows a social sign-in error", async () => {
    useFetch((call) =>
      path(call).endsWith("/sign-in/social") ? json({ message: "Google is not configured" }, 400) : undefined,
    );
    const { user } = renderSignIn();
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(await screen.findByText("Google is not configured")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue with GitHub" }).hasAttribute("disabled")).toBe(false);
  });

  it("signs in with an API key", async () => {
    const calls = useFetch((call) => (path(call).endsWith("/api/auth/me") ? json({ ...meResponse, auth: { ...meResponse.auth, method: "api_key" } }) : undefined));
    const { user, onLogin } = renderSignIn();
    const toggle = screen.getByRole("button", { name: /Use an API key or service key/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const open = screen.getByRole("button", { name: "Open dashboard" });
    await user.type(screen.getByLabelText("API token"), "short");
    expect(open.hasAttribute("disabled")).toBe(true);
    await user.type(screen.getByLabelText("API token"), "-but-now-long-enough");
    await user.click(open);
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(onLogin.mock.calls[0]![0]).toMatchObject({ token: "short-but-now-long-enough", method: "api_key" });
    expect(sessionStorage.getItem(tokenKey)).toBe("short-but-now-long-enough");
    const me = calls.find((call) => path(call).endsWith("/api/auth/me"));
    expect(me).toBeTruthy();
  });

  it("shows an API key error", async () => {
    useFetch((call) => (path(call).endsWith("/api/auth/me") ? json({ error: { message: "Invalid API key" } }, 401) : undefined));
    const { user, onLogin } = renderSignIn();
    await user.click(screen.getByRole("button", { name: /Use an API key or service key/ }));
    await user.type(screen.getByLabelText("API token"), "hub_0123456789abcdef");
    await user.click(screen.getByRole("button", { name: "Open dashboard" }));
    expect(await screen.findByText("Invalid API key")).toBeTruthy();
    expect(onLogin).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(tokenKey)).toBeNull();
  });

  it("creates an account and asks to verify the email", async () => {
    const calls = useFetch((call) => (path(call).endsWith("/sign-up/email") ? json({ token: null, user: { id: "u-2" } }) : undefined));
    const { user } = renderSignIn();
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    expect(screen.getByRole("region", { name: "Create account" })).toBeTruthy();
    expect(screen.getByText("We'll email you a link to verify your address.")).toBeTruthy();
    await user.type(screen.getByLabelText("Name"), "Grace");
    await user.type(screen.getByLabelText("Email"), "grace@acme.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText(/Check your email to verify your account. We sent a link to grace@acme.dev/)).toBeTruthy();
    expect(calls.find((call) => path(call).endsWith("/sign-up/email"))?.body).toMatchObject({
      name: "Grace",
      email: "grace@acme.dev",
      password: "a-long-password",
    });
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("region", { name: "Sign in" })).toBeTruthy();
  });

  it("shows a sign-up error", async () => {
    useFetch((call) => (path(call).endsWith("/sign-up/email") ? json({ message: "User already exists" }, 422) : undefined));
    const { user } = renderSignIn();
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    await user.type(screen.getByLabelText("Name"), "Grace");
    await user.type(screen.getByLabelText("Email"), "grace@acme.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("User already exists")).toBeTruthy();
  });

  it("sends a reset link from Forgot password with the typed email", async () => {
    const calls = useFetch((call) => (path(call).endsWith("/request-password-reset") ? json({ status: true }) : undefined));
    const { user } = renderSignIn();
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.click(screen.getByRole("button", { name: "Forgot password?" }));
    expect(screen.getByRole("heading", { level: 1, name: "Forgot your password?" })).toBeTruthy();
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("ada@acme.dev");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText(/If an account exists for ada@acme.dev/)).toBeTruthy();
    const request = calls.find((call) => path(call).endsWith("/request-password-reset"));
    expect(request?.body).toMatchObject({ email: "ada@acme.dev" });
    expect(String((request?.body as { redirectTo?: string } | undefined)?.redirectTo)).toEndWith("#/reset-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("region", { name: "Sign in" })).toBeTruthy();
  });
});

describe("ResetPasswordPage", () => {
  it("asks for the emailed link when there is no token", () => {
    useFetch(() => undefined);
    renderPage(<ResetPasswordPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Set a new password" })).toBeTruthy();
    expect(screen.getByText("This page needs the link from the password reset email.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to sign in" }).getAttribute("href")).toBe("#/sign-in");
    expect(count(screen.queryByLabelText("New password"))).toBe(0);
  });

  it("explains a link error", () => {
    useFetch(() => undefined);
    window.history.replaceState(null, "", "/?error=INVALID_TOKEN#/reset-password");
    renderPage(<ResetPasswordPage />);
    expect(screen.getByText("This link is invalid or was already used.")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("sets a new password with the token from the hash", async () => {
    const calls = useFetch((call) => (path(call).endsWith("/reset-password") ? json({ status: true }) : undefined));
    window.history.replaceState(null, "", "/#/reset-password?token=reset-token-1");
    const { user } = renderPage(<ResetPasswordPage />);
    const submit = screen.getByRole("button", { name: "Set new password" });
    await user.type(screen.getByLabelText("New password"), "brand-new-password");
    await user.type(screen.getByLabelText("Confirm password"), "brand-new-passwor");
    expect(await screen.findByText("Passwords don't match.")).toBeTruthy();
    expect(submit.hasAttribute("disabled")).toBe(true);
    await user.type(screen.getByLabelText("Confirm password"), "d");
    await waitFor(() => expect(count(screen.queryByText("Passwords don't match."))).toBe(0));
    await user.click(screen.getByRole("button", { name: "Set new password" }));
    expect(await screen.findByText("Your password was updated. Sign in with the new one.")).toBeTruthy();
    expect(calls.find((call) => path(call).endsWith("/reset-password"))?.body).toEqual({
      newPassword: "brand-new-password",
      token: "reset-token-1",
    });
  });

  it("shows a reset error", async () => {
    useFetch((call) => (path(call).endsWith("/reset-password") ? json({ message: "Token expired" }, 400) : undefined));
    window.history.replaceState(null, "", "/?token=reset-token-2#/reset-password");
    const { user } = renderPage(<ResetPasswordPage />);
    expect(window.location.search).toBe("");
    await user.type(screen.getByLabelText("New password"), "brand-new-password");
    await user.type(screen.getByLabelText("Confirm password"), "brand-new-password");
    await user.click(screen.getByRole("button", { name: "Set new password" }));
    expect(await screen.findByText("Token expired")).toBeTruthy();
  });
});

describe("InvitePage", () => {
  const invitation = {
    id: "inv-1",
    organizationId: "org-1",
    organizationName: "Acme",
    organizationSlug: "acme",
    inviterEmail: "boss@acme.dev",
    email: "ada@acme.dev",
    role: "admin",
    status: "pending",
    expiresAt: "2026-12-20T10:00:00.000Z",
  };

  function renderInvite(session: AuthSession | null) {
    const onSession = mock((_session: AuthSession) => {});
    const onSignOut = mock(() => {});
    const utils = renderPage(
      <InvitePage invitationId="inv-1" onSession={onSession} onSignOut={onSignOut} session={session} />,
    );
    return { ...utils, onSession, onSignOut };
  }

  it("asks visitors to sign in first", async () => {
    useFetch(() => undefined);
    renderInvite(null);
    expect(await screen.findByRole("heading", { level: 1, name: "Join a tenant" })).toBeTruthy();
    expect(screen.getByText(/with the email address the invitation was sent to/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("refuses API-key sessions and offers to sign out", async () => {
    const calls = useFetch(() => undefined);
    const { user, onSignOut } = renderInvite(makeSession({ method: "api_key", token: "hub_key" }));
    expect(screen.getByText(/You are using an API key or service key/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(calls.length).toBe(0);
  });

  it("shows the invitation and accepts it", async () => {
    const calls = useFetch((call) => {
      const p = path(call);
      if (p.endsWith("/organization/get-invitation")) return json(invitation);
      if (p.endsWith("/organization/accept-invitation")) return json({ invitation, member: { id: "m-1" } });
      if (p.endsWith("/get-session")) return json(null);
      if (p.endsWith("/api/auth/me")) return json(meResponse);
      return undefined;
    });
    window.location.hash = "#/invite/inv-1";
    const { user, onSession } = renderInvite(makeSession());
    expect(await screen.findByRole("heading", { level: 1, name: "Join Acme" })).toBeTruthy();
    expect(screen.getByText("boss@acme.dev")).toBeTruthy();
    expect(screen.getByText("admin")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Invitation" }).textContent).toContain("Signed in as me@acme.dev.");
    expect(new URL(calls[0]!.url).searchParams.get("id")).toBe("inv-1");

    await user.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(onSession).toHaveBeenCalledTimes(1));
    expect(window.location.hash).toBe("#/overview");
    expect(sessionStorage.getItem(tenantKey)).toBe("acme");
    expect(calls.find((call) => path(call).endsWith("/accept-invitation"))?.body).toEqual({ invitationId: "inv-1" });
  });

  it("shows an accept error", async () => {
    useFetch((call) => {
      const p = path(call);
      if (p.endsWith("/organization/get-invitation")) return json(invitation);
      if (p.endsWith("/organization/accept-invitation")) return json({ message: "Invitation expired" }, 400);
      return undefined;
    });
    const { user, onSession } = renderInvite(makeSession());
    await user.click(await screen.findByRole("button", { name: "Accept" }));
    expect(await screen.findByText("Invitation expired")).toBeTruthy();
    expect(onSession).not.toHaveBeenCalled();
  });

  it("declines and goes to the dashboard", async () => {
    const calls = useFetch((call) => {
      const p = path(call);
      if (p.endsWith("/organization/get-invitation")) return json(invitation);
      if (p.endsWith("/organization/reject-invitation")) return json({ invitation, member: null });
      return undefined;
    });
    const { user } = renderInvite(makeSession());
    await user.click(await screen.findByRole("button", { name: "Decline" }));
    await waitFor(() => expect(window.location.hash).toBe("#/overview"));
    expect(calls.some((call) => path(call).endsWith("/reject-invitation"))).toBe(true);
  });

  it("explains a missing invitation and offers another account", async () => {
    useFetch((call) =>
      path(call).endsWith("/organization/get-invitation") ? json({ message: "Invitation not found" }, 404) : undefined,
    );
    const { user, onSignOut } = renderInvite(makeSession());
    expect(await screen.findByText("Invitation not found")).toBeTruthy();
    expect(screen.getByText(/The invitation may have expired/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Join a tenant" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use another account" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});
