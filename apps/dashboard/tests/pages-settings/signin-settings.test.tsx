import { describe, expect, it } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthSettings, AuthSettingsView } from "@/api";
import { changedAuthSettings, parseDomains, SignInSettings } from "@/dashboard/signin-settings";
import { confirmWith, dialogsClosed, fakeApi, findDialog, renderPage } from "../pages-core/helpers";
import { quietQueryErrors } from "../pages-build/render-page";

quietQueryErrors();

const defaults: AuthSettings = {
  emailPassword: true,
  signUp: true,
  google: true,
  github: true,
  requireEmailVerification: false,
  allowedEmailDomains: [],
  blockLeakedPasswords: false,
  turnstile: false,
  twoFactor: true,
  keySignIn: true,
};

function makeView(
  settings: Partial<AuthSettings> = {},
  integrations: Partial<AuthSettingsView["integrations"]> = {},
): AuthSettingsView {
  const merged = { ...defaults, ...settings };
  const ints = { google: true, github: true, turnstile: true, ...integrations };
  return {
    settings: merged,
    effective: {
      ...merged,
      google: merged.google && ints.google,
      github: merged.github && ints.github,
      turnstile: merged.turnstile && ints.turnstile,
    },
    integrations: ints,
    defaults,
  };
}

function renderSettings(view: AuthSettingsView, update?: (patch: Partial<AuthSettings>) => Promise<AuthSettingsView>) {
  const { fake, client } = fakeApi({
    authSettings: async () => view,
    updateAuthSettings: update ?? (async (patch) => makeView({ ...view.settings, ...patch }, view.integrations)),
  });
  const utils = renderPage(<SignInSettings cacheKey="test" client={client} />);
  return { ...utils, fake };
}

const toggle = (name: string) => screen.getByRole("switch", { name }) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Save changes" });

describe("SignInSettings", () => {
  it("renders every group and switch from the stored settings", async () => {
    renderSettings(makeView({ requireEmailVerification: true }));
    await screen.findByRole("switch", { name: "Email and password" });

    for (const legend of ["Methods", "New accounts", "Protection"]) {
      expect(screen.getByRole("group", { name: legend })).toBeTruthy();
    }
    expect(toggle("Email and password").checked).toBe(true);
    expect(toggle("Allow sign-up").checked).toBe(true);
    expect(toggle("Require email verification").checked).toBe(true);
    expect(toggle("Block leaked passwords").checked).toBe(false);
    expect(toggle("Allow two-factor sign-in").checked).toBe(true);
    expect(toggle("Sign in with a key").checked).toBe(true);
    // Differs from the env default, so the default is shown.
    expect(screen.getAllByText("Default: off")).toHaveLength(1);
    expect(screen.getByText("Any domain may sign up.")).toBeTruthy();
    expect((save() as HTMLButtonElement).disabled).toBe(true);
  });

  it("marks unconfigured integrations and names their env vars", async () => {
    renderSettings(makeView({ turnstile: true }, { google: false, turnstile: false }));
    await screen.findByRole("switch", { name: "Google" });

    expect(toggle("Google").disabled).toBe(true);
    expect(toggle("Google").checked).toBe(false);
    expect(toggle("GitHub").disabled).toBe(false);
    expect(toggle("Cloudflare Turnstile").disabled).toBe(true);
    expect(toggle("Cloudflare Turnstile").checked).toBe(false);
    expect(screen.getAllByText("Not configured")).toHaveLength(2);
    expect(screen.getByText(/GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/)).toBeTruthy();
    expect(screen.getByText(/TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY/)).toBeTruthy();
    expect(screen.queryByText(/GITHUB_CLIENT_ID/)).toBeNull();
  });

  it("sends only the changed fields", async () => {
    const { user, fake } = renderSettings(makeView());
    await screen.findByRole("switch", { name: "Block leaked passwords" });

    await user.click(toggle("Block leaked passwords"));
    await user.click(toggle("Require email verification"));
    await user.click(toggle("Allow two-factor sign-in"));
    await user.click(toggle("Allow two-factor sign-in"));
    expect(screen.getByRole("status").textContent).toContain("2 unsaved changes");
    await user.click(save());

    await waitFor(() => expect(fake.updateAuthSettings).toHaveBeenCalledTimes(1));
    expect(fake.updateAuthSettings.mock.calls[0]![0]).toEqual({
      blockLeakedPasswords: true,
      requireEmailVerification: true,
    });
    expect(await screen.findByText("Sign-in settings saved.")).toBeTruthy();
    expect(toggle("Block leaked passwords").checked).toBe(true);
    expect((save() as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks before turning off a sign-in method and sends nothing on cancel", async () => {
    const { user, fake } = renderSettings(makeView());
    await screen.findByRole("switch", { name: "GitHub" });

    await user.click(toggle("GitHub"));
    await user.click(save());
    const dialog = await findDialog("Turn off a sign-in method?");
    expect(dialog.textContent).toContain("GitHub sign-in will stop working");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await dialogsClosed();
    expect(fake.updateAuthSettings).not.toHaveBeenCalled();

    await user.click(save());
    await confirmWith(user, "Turn off a sign-in method?", "Turn off and save");
    await waitFor(() => expect(fake.updateAuthSettings).toHaveBeenCalledTimes(1));
    expect(fake.updateAuthSettings.mock.calls[0]![0]).toEqual({ github: false });
  });

  it("asks before closing sign-up", async () => {
    const { user, fake } = renderSettings(makeView());
    await screen.findByRole("switch", { name: "Allow sign-up" });

    await user.click(toggle("Allow sign-up"));
    await user.click(save());
    const dialog = await findDialog("Close sign-up?");
    expect(dialog.textContent).toContain("without an invitation");
    await confirmWith(user, "Close sign-up?", "Close sign-up");
    await waitFor(() => expect(fake.updateAuthSettings.mock.calls[0]![0]).toEqual({ signUp: false }));
  });

  it("does not ask when turning a method on", async () => {
    const { user, fake } = renderSettings(makeView({ github: false }));
    await screen.findByRole("switch", { name: "GitHub" });

    await user.click(toggle("GitHub"));
    await user.click(save());
    await waitFor(() => expect(fake.updateAuthSettings.mock.calls[0]![0]).toEqual({ github: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the server's 400 message and keeps the draft", async () => {
    const { user, fake } = renderSettings(makeView({ google: false, github: false }), async () => {
      throw new Error("Keep at least one sign-in method on: email and password, or a configured Google or GitHub app");
    });
    await screen.findByRole("switch", { name: "Email and password" });

    await user.click(toggle("Email and password"));
    await user.click(save());
    await confirmWith(user, "Turn off a sign-in method?", "Turn off and save");

    expect(await screen.findByText(/Keep at least one sign-in method on/)).toBeTruthy();
    expect(fake.updateAuthSettings.mock.calls[0]![0]).toEqual({ emailPassword: false });
    expect(toggle("Email and password").checked).toBe(false);
    expect((save() as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables the controls while saving", async () => {
    let finish: (view: AuthSettingsView) => void = () => {};
    const { user } = renderSettings(
      makeView(),
      () =>
        new Promise<AuthSettingsView>((resolve) => {
          finish = resolve;
        }),
    );
    await screen.findByRole("switch", { name: "Block leaked passwords" });

    await user.click(toggle("Block leaked passwords"));
    await user.click(save());
    await waitFor(() => expect(toggle("Email and password").disabled).toBe(true));
    expect((screen.getByRole("button", { name: "Discard" }) as HTMLButtonElement).disabled).toBe(true);
    finish(makeView({ blockLeakedPasswords: true }));
    await waitFor(() => expect(toggle("Email and password").disabled).toBe(false));
  });

  it("adds, validates and removes allowed domains", async () => {
    const { user, fake } = renderSettings(makeView({ allowedEmailDomains: ["acme.dev"] }));
    const input = await screen.findByLabelText("Allowed email domains", { selector: "input" });
    expect(within(screen.getByRole("list", { name: "Allowed email domains" })).getByText("acme.dev")).toBeTruthy();

    await user.type(input, "not a domain{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("not is not a domain name.");
    expect(input.getAttribute("aria-invalid")).toBe("true");

    await user.clear(input);
    await user.type(input, "ACME.dev");
    await user.click(screen.getByRole("button", { name: "Add domain" }));
    expect(screen.getByRole("alert").textContent).toBe("Already in the list.");

    await user.clear(input);
    await user.type(input, "Example.org, @team.example.com{Enter}");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Remove acme.dev" }));

    await user.click(save());
    await waitFor(() => expect(fake.updateAuthSettings).toHaveBeenCalledTimes(1));
    expect(fake.updateAuthSettings.mock.calls[0]![0]).toEqual({
      allowedEmailDomains: ["example.org", "team.example.com"],
    });
  });

  it("discards the draft", async () => {
    const { user } = renderSettings(makeView());
    await screen.findByRole("switch", { name: "Block leaked passwords" });
    await user.click(toggle("Block leaked passwords"));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(toggle("Block leaked passwords").checked).toBe(false);
    expect((save() as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a load error", async () => {
    const { client } = fakeApi({
      authSettings: async () => {
        throw new Error("Platform admin only");
      },
    });
    renderPage(<SignInSettings cacheKey="test" client={client} />);
    expect(await screen.findByText("Platform admin only")).toBeTruthy();
  });
});

describe("sign-in settings helpers", () => {
  it("diffs settings field by field, domains by value", () => {
    expect(changedAuthSettings(defaults, { ...defaults })).toEqual({});
    expect(
      changedAuthSettings(defaults, { ...defaults, signUp: false, allowedEmailDomains: ["a.dev"] }),
    ).toEqual({ signUp: false, allowedEmailDomains: ["a.dev"] });
    expect(
      changedAuthSettings({ ...defaults, allowedEmailDomains: ["a.dev"] }, { ...defaults, allowedEmailDomains: [] }),
    ).toEqual({ allowedEmailDomains: [] });
  });

  it("parses domain lists", () => {
    expect(parseDomains("a.dev b.dev,c.dev; a.dev", [])).toEqual({ domains: ["a.dev", "b.dev", "c.dev"], error: null });
    expect(parseDomains("  ", []).error).toBe("Enter a domain, for example example.com.");
    expect(parseDomains("-bad.dev", []).error).toBe("-bad.dev is not a domain name.");
    expect(parseDomains("localhost", []).error).toBe("localhost is not a domain name.");
    const many = Array.from({ length: 50 }, (_, index) => `d${index}.dev`);
    expect(parseDomains("new.dev", many).error).toBe("Up to 50 domains.");
  });
});
