/**
 * Cloudflare Turnstile on the sign-in pages. `window.turnstile` is a fake
 * (./auth-helpers), so the real script is never fetched except in the loader
 * test, where the request is answered by the stub.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { render, screen, waitFor } from "@testing-library/react";

import type { AuthSession } from "@/api";
import { applyBranding, defaultBranding, parseBranding } from "@/branding";
import { Turnstile, loadTurnstile, turnstileScriptUrl } from "@/components/turnstile";
import { SignInPage } from "@/dashboard/auth-pages";
import { fakeTurnstile, makeAuthConfig, path, stubFetchWithHeaders } from "./auth-helpers";
import { count, json, renderPage, type FetchHandler } from "./helpers";

let cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  applyBranding(defaultBranding);
  for (const script of document.querySelectorAll("script[src*='challenges.cloudflare.com']")) script.remove();
});

function setup(handler: FetchHandler = () => undefined) {
  const stub = stubFetchWithHeaders(handler);
  const turnstile = fakeTurnstile();
  cleanups.push(stub.restore, turnstile.restore);
  const onLogin = mock((_session: AuthSession) => {});
  const utils = renderPage(
    <SignInPage config={makeAuthConfig({ turnstileSiteKey: "0x4AAAAAAA-site" })} onLogin={onLogin} />,
  );
  return { ...utils, stub, turnstile, onLogin };
}

const hint = "Complete the security check to continue.";

describe("Turnstile on sign-in", () => {
  it("renders the widget with the site key and holds the submit until it passes", async () => {
    const { user, turnstile } = setup();
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    const options = turnstile.live().options;
    expect(options.sitekey).toBe("0x4AAAAAAA-site");
    expect(options.theme).toBe("dark");
    expect(screen.getByRole("group", { name: "Security check" })).toBeTruthy();

    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "right-password");
    const submit = screen.getByRole("button", { name: "Sign in" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(hint)).toBeTruthy();

    await turnstile.solve("token-1");
    expect(submit.hasAttribute("disabled")).toBe(false);
    expect(count(screen.queryByText(hint))).toBe(0);
  });

  it("sends the token in x-captcha-response and resets the widget after submit", async () => {
    const { user, turnstile, stub } = setup((call) =>
      path(call).endsWith("/sign-in/email") ? json({ message: "Invalid email or password" }, 401) : undefined,
    );
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await turnstile.solve("token-1");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Invalid email or password")).toBeTruthy();
    expect(stub.headersFor("/sign-in/email")?.["x-captcha-response"]).toBe("token-1");
    // A token works once: the widget is reset and the button waits for a new one.
    expect(turnstile.api.reset).toHaveBeenCalledWith(turnstile.live().id);
    expect(screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(hint)).toBeTruthy();
  });

  it("does not treat a failed captcha as an unverified email", async () => {
    const { user, turnstile } = setup((call) =>
      path(call).endsWith("/sign-in/email")
        ? json({ message: "Captcha verification failed", code: "VERIFICATION_FAILED" }, 403)
        : undefined,
    );
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "right-password");
    await turnstile.solve();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Captcha verification failed")).toBeTruthy();
    expect(count(screen.queryByText(/Verify your email first/))).toBe(0);
  });

  it("sends the token on sign-up", async () => {
    const { user, turnstile, stub } = setup((call) =>
      path(call).endsWith("/sign-up/email") ? json({ token: null, user: { id: "u-2" } }) : undefined,
    );
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    // The sign-in widget went away with its form; sign-up has its own.
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(2));
    expect(turnstile.api.remove).toHaveBeenCalledWith("widget-1");
    await user.type(screen.getByLabelText("Name"), "Grace");
    await user.type(screen.getByLabelText("Email"), "grace@acme.dev");
    await user.type(screen.getByLabelText("Password"), "a-long-password");
    expect(screen.getByRole("button", { name: "Create account" }).hasAttribute("disabled")).toBe(true);
    await turnstile.solve("token-up");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText(/Check your email to verify your account/)).toBeTruthy();
    expect(stub.headersFor("/sign-up/email")?.["x-captcha-response"]).toBe("token-up");
  });

  it("sends the token on forgot password", async () => {
    const { user, turnstile, stub } = setup((call) =>
      path(call).endsWith("/request-password-reset") ? json({ status: true }) : undefined,
    );
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.click(screen.getByRole("button", { name: "Forgot password?" }));
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Send reset link" }).hasAttribute("disabled")).toBe(true);
    await turnstile.solve("token-reset");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText(/If an account exists for ada@acme.dev/)).toBeTruthy();
    expect(stub.headersFor("/request-password-reset")?.["x-captcha-response"]).toBe("token-reset");
  });

  it("drops an expired token and asks for a new check", async () => {
    const { user, turnstile } = setup();
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "right-password");
    await turnstile.solve();
    expect(screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled")).toBe(false);
    await turnstile.expire();
    expect(screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled")).toBe(true);
    expect(turnstile.api.reset).toHaveBeenCalledTimes(1);
    expect(screen.getByText(hint)).toBeTruthy();
  });

  it("explains a failed check and retries on request", async () => {
    const { user, turnstile } = setup();
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    await turnstile.fail();
    expect(screen.getByText(/The security check failed./)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(turnstile.api.reset).toHaveBeenCalledWith("widget-1");
    expect(screen.getByText(hint)).toBeTruthy();
  });

  it("sends no captcha header and shows no widget without a site key", async () => {
    const stub = stubFetchWithHeaders((call) =>
      path(call).endsWith("/sign-in/email") ? json({ message: "Invalid email or password" }, 401) : undefined,
    );
    const turnstile = fakeTurnstile();
    cleanups.push(stub.restore, turnstile.restore);
    const { user } = renderPage(<SignInPage config={makeAuthConfig()} onLogin={() => {}} />);
    expect(count(screen.queryByRole("group", { name: "Security check" }))).toBe(0);
    await user.type(screen.getByLabelText("Email"), "ada@acme.dev");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Invalid email or password")).toBeTruthy();
    expect(stub.headersFor("/sign-in/email")?.["x-captcha-response"]).toBeUndefined();
    expect(turnstile.api.render).not.toHaveBeenCalled();
  });
});

describe("Turnstile widget", () => {
  it("follows a light brand", async () => {
    applyBranding(parseBranding({ scheme: "light" }));
    const turnstile = fakeTurnstile();
    cleanups.push(turnstile.restore);
    render(<Turnstile onToken={() => {}} siteKey="key" />);
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    expect(turnstile.live().options.theme).toBe("light");
  });

  it("removes the widget on unmount", async () => {
    const turnstile = fakeTurnstile();
    cleanups.push(turnstile.restore);
    const { unmount } = render(<Turnstile onToken={() => {}} siteKey="key" />);
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    unmount();
    expect(turnstile.api.remove).toHaveBeenCalledWith("widget-1");
  });

  /**
   * Capture scripts instead of adding them to the page (happy-dom does not
   * run external scripts); the test fires their load and error events.
   */
  function captureScripts() {
    const scripts: HTMLScriptElement[] = [];
    const original = document.head.append.bind(document.head);
    document.head.append = (...nodes: Array<Node | string>) => {
      for (const node of nodes) if (node instanceof HTMLScriptElement) scripts.push(node);
    };
    cleanups.push(() => {
      document.head.append = original;
    });
    return scripts;
  }

  it("adds the explicit-render script once and uses it when it loads", async () => {
    delete window.turnstile;
    const scripts = captureScripts();
    const first = loadTurnstile();
    const second = loadTurnstile();
    expect(first).toBe(second);
    expect(scripts.length).toBe(1);
    expect(scripts[0]!.src).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
    expect(turnstileScriptUrl).toBe(scripts[0]!.src);
    expect(scripts[0]!.async).toBe(true);

    const turnstile = fakeTurnstile();
    cleanups.push(turnstile.restore);
    scripts[0]!.dispatchEvent(new Event("load"));
    expect(await first).toBe(turnstile.api);
    // Once loaded, later calls use window.turnstile without another script.
    await loadTurnstile();
    expect(scripts.length).toBe(1);
  });

  it("reports a load failure and adds the script again on the next attempt", async () => {
    delete window.turnstile;
    const scripts = captureScripts();
    const first = loadTurnstile();
    scripts[0]!.dispatchEvent(new Event("error"));
    let failed = false;
    await first.catch(() => {
      failed = true;
    });
    expect(failed).toBe(true);

    render(<Turnstile onToken={() => {}} siteKey="key" />);
    expect(scripts.length).toBe(2);
    scripts[1]!.dispatchEvent(new Event("error"));
    expect(await screen.findByText("The security check could not load. Reload the page to try again.")).toBeTruthy();
  });
});
