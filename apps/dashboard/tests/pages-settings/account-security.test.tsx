import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthPublicConfig } from "@/api";
import { AccountSecurity, totpSecret } from "@/dashboard/account-security";
import {
  confirmWith,
  dialogsClosed,
  fakeApi,
  findDialog,
  json,
  makeSession,
  renderPage,
  stubFetch,
  type FetchCall,
} from "../pages-core/helpers";
import { quietQueryErrors } from "../pages-build/render-page";

quietQueryErrors();

const totpURI = "otpauth://totp/Hub:me%40acme.dev?secret=JBSWY3DPEHPK3PXP&issuer=Hub";
const backupCodes = ["aaaa-1111", "bbbb-2222", "cccc-3333"];

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

const pathOf = (call: FetchCall) => new URL(call.url).pathname;

/**
 * Fake Better Auth identity routes. `state.enabled` is what get-session
 * reports; enable/verify/disable move it like the server would.
 */
function identityServer(options: { enabled?: boolean; verifyFails?: boolean; passwordFails?: boolean } = {}) {
  const state = { enabled: options.enabled ?? false };
  const stub = stubFetch((call) => {
    const path = pathOf(call);
    if (path === "/api/identity/get-session") {
      return json({
        session: { id: "s1", userId: "u-me", expiresAt: "2027-01-01T00:00:00.000Z" },
        user: { id: "u-me", email: "me@acme.dev", name: "Me", twoFactorEnabled: state.enabled },
      });
    }
    const wrongPassword = () => json({ code: "INVALID_PASSWORD", message: "Invalid password" }, 400);
    if (path === "/api/identity/two-factor/enable") {
      if (options.passwordFails) return wrongPassword();
      return json({ totpURI, backupCodes });
    }
    if (path === "/api/identity/two-factor/verify-totp") {
      if (options.verifyFails) return json({ code: "INVALID_CODE", message: "Invalid code" }, 401);
      state.enabled = true;
      return json({ token: "t" });
    }
    if (path === "/api/identity/two-factor/disable") {
      if (options.passwordFails) return wrongPassword();
      state.enabled = false;
      return json({ status: true });
    }
    if (path === "/api/identity/two-factor/generate-backup-codes") {
      return json({ status: true, backupCodes: ["dddd-4444", "eeee-5555"] });
    }
    return undefined;
  });
  restore = stub.restore;
  return { state, calls: stub.calls };
}

function config(twoFactor: boolean): AuthPublicConfig {
  return {
    appName: "Hub",
    methods: { emailPassword: true, google: false, github: false },
    signUp: true,
    needsSetup: false,
    firstUserBecomesAdmin: false,
    requireEmailVerification: false,
    allowedEmailDomains: [],
    twoFactor,
    keySignIn: true,
    turnstileSiteKey: null,
  };
}

function renderSecurity(options: { twoFactor?: boolean; method?: "session" | "api_key" } = {}) {
  const { fake, client } = fakeApi({ authConfig: async () => config(options.twoFactor ?? true) });
  const session = makeSession({
    method: options.method ?? "session",
    token: options.method === "api_key" ? "hub_key" : "",
  });
  const utils = renderPage(<AccountSecurity cacheKey="test" client={client} session={session} />);
  return { ...utils, fake };
}

const bodyOf = (calls: FetchCall[], path: string) => calls.find((call) => pathOf(call) === path)?.body;

describe("AccountSecurity", () => {
  it("renders nothing for an API-key session", async () => {
    const { calls } = identityServer();
    const { container, fake } = renderSecurity({ method: "api_key" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
    expect(fake.authConfig).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("turns on two-factor: password, QR, code, then backup codes once", async () => {
    const { calls } = identityServer();
    const { user } = renderSecurity();

    expect(await screen.findByText("Off")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Turn on" }));

    const passwordDialog = await findDialog("Turn on two-factor sign-in");
    await user.type(within(passwordDialog).getByLabelText(/Password/), "hunter2!");
    await user.click(within(passwordDialog).getByRole("button", { name: "Continue" }));

    const setup = await findDialog("Set up your authenticator app");
    expect(bodyOf(calls, "/api/identity/two-factor/enable")).toEqual({ password: "hunter2!", method: "totp" });
    const qr = within(setup).getByRole("img", { name: "QR code for your authenticator app" }) as HTMLImageElement;
    expect(qr.getAttribute("src")?.startsWith("data:image/png;base64,")).toBe(true);
    expect(within(setup).getByText("JBSW Y3DP EHPK 3PXP")).toBeTruthy();
    expect(within(setup).getByRole("button", { name: "Copy setup key" })).toBeTruthy();

    const submit = within(setup).getByRole("button", { name: "Verify and turn on" }) as HTMLButtonElement;
    const codeInput = within(setup).getByLabelText(/Code from the app/);
    await user.type(codeInput, "12a34");
    expect((codeInput as HTMLInputElement).value).toBe("1234");
    expect(submit.disabled).toBe(true);
    await user.type(codeInput, "56");
    expect(submit.disabled).toBe(false);
    await user.click(submit);

    const codesDialog = await findDialog("Save your backup codes");
    expect(bodyOf(calls, "/api/identity/two-factor/verify-totp")).toEqual({ code: "123456" });
    const list = within(codesDialog).getByRole("list", { name: "Backup codes" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(backupCodes);

    const done = within(codesDialog).getByRole("button", { name: "Done" }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    await user.click(within(codesDialog).getByRole("checkbox", { name: "I saved these codes somewhere safe." }));
    expect(done.disabled).toBe(false);
    await user.click(done);
    await dialogsClosed();

    expect(await screen.findByText("On")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Two-factor sign-in is on.");
    expect(screen.getByRole("button", { name: "Turn off" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it("shows a wrong code and a wrong password", async () => {
    identityServer({ verifyFails: true });
    const { user } = renderSecurity();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    const passwordDialog = await findDialog("Turn on two-factor sign-in");
    await user.type(within(passwordDialog).getByLabelText(/Password/), "pw");
    await user.click(within(passwordDialog).getByRole("button", { name: "Continue" }));
    const setup = await findDialog("Set up your authenticator app");
    await user.type(within(setup).getByLabelText(/Code from the app/), "000000");
    await user.click(within(setup).getByRole("button", { name: "Verify and turn on" }));
    expect(await within(setup).findByText("Invalid code")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Save your backup codes" })).toBeNull();
  });

  it("keeps the password dialog open on a wrong password", async () => {
    identityServer({ passwordFails: true });
    const { user } = renderSecurity();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    const dialog = await findDialog("Turn on two-factor sign-in");
    await user.type(within(dialog).getByLabelText(/Password/), "nope");
    await user.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(await within(dialog).findByText("Invalid password")).toBeTruthy();
  });

  it("hides Turn on when the install does not allow two-factor", async () => {
    identityServer();
    renderSecurity({ twoFactor: false });
    expect(await screen.findByText("Not available on this install.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it("still lets a user who has two-factor turn it off, after a confirm and the password", async () => {
    const { calls } = identityServer({ enabled: true });
    const { user } = renderSecurity({ twoFactor: false });
    expect(await screen.findByText("On")).toBeTruthy();

    // Cancelling the confirm asks for nothing.
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    const confirmDialog = await findDialog("Turn off two-factor sign-in?");
    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    await dialogsClosed();
    expect(screen.queryByRole("dialog", { name: "Turn off two-factor sign-in" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Turn off" }));
    await confirmWith(user, "Turn off two-factor sign-in?", "Continue");
    const passwordDialog = await findDialog("Turn off two-factor sign-in");
    await user.type(within(passwordDialog).getByLabelText(/Password/), "pw");
    await user.click(within(passwordDialog).getByRole("button", { name: "Turn off" }));

    await waitFor(() => expect(bodyOf(calls, "/api/identity/two-factor/disable")).toEqual({ password: "pw" }));
    expect(await screen.findByText("Off")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Two-factor sign-in is off.");
    // Not allowed on this install, so it cannot be turned back on here.
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it("creates new backup codes and downloads them as text", async () => {
    const { calls } = identityServer({ enabled: true });
    const created: Blob[] = [];
    const createSpy = spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      created.push(blob as Blob);
      return "blob:codes";
    });
    const revokeSpy = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const { user } = renderSecurity();
      await user.click(await screen.findByRole("button", { name: "New backup codes" }));
      const dialog = await findDialog("New backup codes");
      await user.type(within(dialog).getByLabelText(/Password/), "pw");
      await user.click(within(dialog).getByRole("button", { name: "Create codes" }));

      const codesDialog = await findDialog("Save your backup codes");
      expect(bodyOf(calls, "/api/identity/two-factor/generate-backup-codes")).toEqual({ password: "pw" });
      expect(codesDialog.textContent).toContain("Your old backup codes no longer work");
      expect(within(codesDialog).getByText("dddd-4444")).toBeTruthy();

      await user.click(within(codesDialog).getByRole("button", { name: /Download \.txt/ }));
      expect(created).toHaveLength(1);
      const text = await created[0]!.text();
      expect(text).toContain("me@acme.dev");
      expect(text).toContain("dddd-4444\neeee-5555");
      expect(revokeSpy).toHaveBeenCalledWith("blob:codes");
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });
});

describe("totpSecret", () => {
  it("reads the secret of an otpauth URI", () => {
    expect(totpSecret(totpURI)).toBe("JBSWY3DPEHPK3PXP");
    expect(totpSecret("otpauth://totp/x?issuer=Hub")).toBe("");
  });
});
