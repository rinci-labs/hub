import { beforeEach, describe, expect, it, mock, setDefaultTimeout, type Mock } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AuthSession } from "@/api";
import {
  cloudflareMethods,
  type CloudflareApi,
  type CloudflareSetupStatus,
  type CloudflareTokenResult,
} from "@/cloudflare-api";
import {
  CloudflareSetupPage,
  joinHostname,
  splitNextSteps,
  stepStates,
  stepsDone,
  subdomainOf,
  TOKEN_PAGE_URL,
  TUNNEL_COMMAND,
} from "@/dashboard/cloudflare-setup";
import {
  adminSession,
  deferred,
  expectAbsent,
  expectPresent,
  fakeClient,
  findDialog,
  pickOption,
  quietQueryErrors,
  renderPage,
  waitForNoDialog,
  type FakeClient,
} from "../pages-build/render-page";

setDefaultTimeout(30_000);
quietQueryErrors();

// ------------------------------------------------------------------ fixtures

function platformAdmin(): AuthSession {
  return { ...adminSession(), platformAdmin: true };
}

const NOT_CONNECTED: CloudflareSetupStatus = {
  connected: false,
  account: null,
  zone: null,
  hostname: null,
  tunnel: null,
  dns: null,
  turnstile: null,
  tunnelTokenWritten: false,
  publicUrl: "http://localhost:8080",
  publicUrlMatchesHostname: false,
  nextSteps: [],
};

const CONNECTED: CloudflareSetupStatus = { ...NOT_CONNECTED, connected: true };

const TARGET_SET: CloudflareSetupStatus = {
  ...CONNECTED,
  account: { id: "acc-1", name: "Main account" },
  zone: { id: "zone-1", name: "example.com" },
  hostname: "hub.example.com",
};

const TUNNEL_DONE: CloudflareSetupStatus = {
  ...TARGET_SET,
  tunnel: { id: "tun-1", name: "hub-tunnel", status: "healthy" },
  tunnelTokenWritten: true,
};

const ALL_DONE: CloudflareSetupStatus = {
  ...TUNNEL_DONE,
  turnstile: { siteKey: "0x4AAAAAAA-site" },
  nextSteps: [
    "PUBLIC_URL=https://hub.example.com",
    "TURNSTILE_SITE_KEY=0x4AAAAAAA-site",
    "docker compose up -d",
  ],
};

const CHOICES: CloudflareTokenResult = {
  accounts: [
    { id: "acc-1", name: "Main account" },
    { id: "acc-2", name: "Other account" },
  ],
  zones: [
    { id: "zone-1", name: "example.com", accountId: "acc-1" },
    { id: "zone-2", name: "example.org", accountId: "acc-1" },
    { id: "zone-3", name: "other.net", accountId: "acc-2" },
  ],
};

type CloudflareMocks = { [K in keyof CloudflareApi]: Mock<CloudflareApi[K]> };

let fake: FakeClient;
/** The Cloudflare calls, as mocks on the fake client (cloudflareApi() uses them as is). */
let cf: CloudflareMocks;

beforeEach(() => {
  fake = fakeClient();
  const mocks = {} as Record<string, Mock<(...args: unknown[]) => unknown>>;
  for (const name of cloudflareMethods) {
    mocks[name] = mock((..._args: unknown[]): unknown => Promise.reject(new Error(`${name} not mocked`)));
  }
  cf = mocks as unknown as CloudflareMocks;
  Object.assign(fake.client, cf);
  cf.cloudflareSetup.mockResolvedValue(NOT_CONNECTED);
});

function renderSetup(session = platformAdmin()) {
  return renderPage(<CloudflareSetupPage cacheKey="test" client={fake.client} session={session} />);
}

function step(name: RegExp): HTMLElement {
  return screen.getByRole("region", { name });
}

async function findStep(name: RegExp): Promise<HTMLElement> {
  return screen.findByRole("region", { name });
}

function button(container: HTMLElement, name: string | RegExp): HTMLButtonElement {
  return within(container).getByRole("button", { name }) as HTMLButtonElement;
}

function isDisabled(element: HTMLElement): boolean {
  return (
    (element as HTMLButtonElement).disabled ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

function stepperStates(): string[] {
  const list = screen.getByRole("navigation", { name: "Setup progress" }).querySelector("ol");
  expectPresent(list);
  return Array.from(list.querySelectorAll("li")).map((item) => item.getAttribute("data-state") ?? "");
}

// --------------------------------------------------------------- pure logic

describe("cloudflare setup helpers", () => {
  it("joins a subdomain and a zone, and accepts the apex or a full name", () => {
    expect(joinHostname("hub", "example.com")).toBe("hub.example.com");
    expect(joinHostname("", "example.com")).toBe("example.com");
    expect(joinHostname(" Hub.Example.com ", "example.com")).toBe("hub.example.com");
    expect(joinHostname("example.com", "example.com")).toBe("example.com");
  });

  it("finds the subdomain part of a hostname", () => {
    expect(subdomainOf("hub.example.com", "example.com")).toBe("hub");
    expect(subdomainOf("example.com", "example.com")).toBe("");
    expect(subdomainOf(null, "example.com")).toBe("");
  });

  it("splits next steps into .env lines and commands", () => {
    expect(splitNextSteps(ALL_DONE.nextSteps)).toEqual({
      env: ["PUBLIC_URL=https://hub.example.com", "TURNSTILE_SITE_KEY=0x4AAAAAAA-site"],
      commands: ["docker compose up -d"],
    });
  });

  it("marks steps done, current and pending in order", () => {
    expect(stepStates(stepsDone(NOT_CONNECTED))).toEqual(["current", "pending", "pending", "pending", "pending"]);
    expect(stepStates(stepsDone(TARGET_SET))).toEqual(["done", "done", "current", "pending", "pending"]);
    expect(stepStates(stepsDone(ALL_DONE))).toEqual(["done", "done", "done", "done", "current"]);
    expect(stepStates(stepsDone({ ...ALL_DONE, publicUrlMatchesHostname: true }))).toEqual([
      "done",
      "done",
      "done",
      "done",
      "done",
    ]);
  });
});

// ---------------------------------------------------------------- the page

describe("CloudflareSetupPage: access and loading", () => {
  it("refuses callers that are not platform admins and does not call the API", () => {
    renderSetup(adminSession());
    expect(screen.getByText("Only platform admins can set up Cloudflare.")).toBeTruthy();
    expect(cf.cloudflareSetup).not.toHaveBeenCalled();
  });

  it("shows a loading state, then the wizard", async () => {
    const pending = deferred<CloudflareSetupStatus>();
    cf.cloudflareSetup.mockReturnValue(pending.promise);
    const { container } = renderSetup();
    await waitFor(() => expectPresent(container.querySelector('[aria-busy="true"]')));
    pending.resolve(NOT_CONNECTED);
    await findStep(/1\. Connect/);
    expectAbsent(container.querySelector('[aria-busy="true"]'));
  });

  it("shows the API error when the status cannot be loaded", async () => {
    cf.cloudflareSetup.mockRejectedValue(new Error("Only platform admins"));
    renderSetup();
    expect(await screen.findByText("Only platform admins")).toBeTruthy();
  });

  it("has an intro with the token notice and a link to the self-hosting docs", async () => {
    renderSetup();
    await findStep(/1\. Connect/);
    expect(screen.getByText("The API token is stored encrypted and is never shown again.")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Self-hosting guide" });
    expect(link.getAttribute("href")).toBe("#/docs/self-hosting");
  });

  it("lays out for phones: a container, a vertical stepper that turns horizontal when wide", async () => {
    const { container } = renderSetup();
    await findStep(/1\. Connect/);
    expectPresent(container.querySelector(".\\@container\\/cf"));
    const list = screen.getByTestId("cloudflare-stepper");
    expect(list.tagName).toBe("OL");
    expect(list.className).toContain("flex-col");
    expect(list.className).toContain("@2xl/cf:flex-row");
    // The two reachability choices stack until the container is wide.
    const choices = step(/3\. Make it reachable/).querySelector('[data-choice="tunnel"]')?.parentElement;
    expectPresent(choices ?? null);
    expect(choices!.className).toContain("@2xl/cf:grid-cols-2");
  });
});

describe("CloudflareSetupPage: not connected", () => {
  it("asks for a token in a password field, with help and the right states", async () => {
    renderSetup();
    const connect = await findStep(/1\. Connect/);
    const field = within(connect).getByLabelText("API token") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(connect.getAttribute("aria-current")).toBe("step");

    const help = within(connect).getByText("How to create a token");
    expect(help.tagName).toBe("SUMMARY");
    const permissions = within(connect).getByRole("list", { name: "Token permissions" });
    expect(within(permissions).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Account: Cloudflare Tunnel Edit",
      "Account: Turnstile Edit",
      "Zone: DNS Edit",
      "Zone: Zone Read",
    ]);
    const link = within(connect).getByRole("link", { name: /API tokens in the Cloudflare dashboard/ });
    expect(link.getAttribute("href")).toBe(TOKEN_PAGE_URL);

    expect(stepperStates()).toEqual(["current", "pending", "pending", "pending", "pending"]);
    expect(isDisabled(button(connect, "Connect"))).toBe(true);
    expect(isDisabled(button(step(/3\. Make it reachable/), "Create tunnel"))).toBe(true);
    expect(isDisabled(button(step(/3\. Make it reachable/), "Create DNS record"))).toBe(true);
    expect(isDisabled(button(step(/4\. Bot protection/), "Create Turnstile widget"))).toBe(true);
    expect(within(step(/2\. Domain/)).getByText("Finish step 1, Connect, first.")).toBeTruthy();
  });

  it("connects with the exact token, then shows the account and zone pickers", async () => {
    cf.connectCloudflare.mockResolvedValue(CHOICES);
    const { user } = renderSetup();
    const connect = await findStep(/1\. Connect/);
    await user.type(within(connect).getByLabelText("API token"), "cf-token-123");
    cf.cloudflareSetup.mockResolvedValue(CONNECTED);
    await user.click(button(connect, "Connect"));

    await waitFor(() => expect(cf.connectCloudflare).toHaveBeenCalledTimes(1));
    expect(cf.connectCloudflare.mock.calls[0]).toEqual(["cf-token-123"]);
    const domain = step(/2\. Domain/);
    await waitFor(() => expectPresent(within(domain).queryByRole("button", { name: /^Account/ })));
    expect(cf.cloudflareSetup.mock.calls.length).toBeGreaterThan(1);
  });

  it("shows Cloudflare's message when the token is refused", async () => {
    cf.connectCloudflare.mockRejectedValue(new Error("Invalid API Token"));
    const { user } = renderSetup();
    const connect = await findStep(/1\. Connect/);
    await user.type(within(connect).getByLabelText("API token"), "bad");
    await user.click(button(connect, "Connect"));
    expect(await within(connect).findByText("Invalid API Token")).toBeTruthy();
  });

  it("shows a loading label while the token is checked", async () => {
    const pending = deferred<CloudflareTokenResult>();
    cf.connectCloudflare.mockReturnValue(pending.promise);
    const { user } = renderSetup();
    const connect = await findStep(/1\. Connect/);
    await user.type(within(connect).getByLabelText("API token"), "tok");
    await user.click(button(connect, "Connect"));
    expect(await within(connect).findByText("Connecting...")).toBeTruthy();
    pending.resolve(CHOICES);
    await waitFor(() => expectAbsent(within(connect).queryByText("Connecting...")));
  });
});

describe("CloudflareSetupPage: connected", () => {
  async function connectFirst() {
    cf.connectCloudflare.mockResolvedValue(CHOICES);
    const rendered = renderSetup();
    const connect = await findStep(/1\. Connect/);
    await rendered.user.type(within(connect).getByLabelText("API token"), "tok");
    cf.cloudflareSetup.mockResolvedValue(CONNECTED);
    await rendered.user.click(button(connect, "Connect"));
    await waitFor(() => expectPresent(within(step(/2\. Domain/)).queryByRole("button", { name: /^Account/ })));
    return rendered;
  }

  it("saves the target with the zone suffix added to the hostname", async () => {
    cf.setCloudflareTarget.mockResolvedValue({});
    const { user } = await connectFirst();
    const domain = step(/2\. Domain/);
    await pickOption(user, "Account", "Main account", domain);
    await pickOption(user, "Zone", "example.com", domain);
    expect(within(domain).getByText(".example.com")).toBeTruthy();
    await user.type(within(domain).getByLabelText("Hostname"), "hub");
    expect(within(domain).getByText("The hub will answer at https://hub.example.com.")).toBeTruthy();
    await user.click(button(domain, "Save domain"));

    await waitFor(() => expect(cf.setCloudflareTarget).toHaveBeenCalledTimes(1));
    expect(cf.setCloudflareTarget.mock.calls[0]).toEqual([
      { accountId: "acc-1", zoneId: "zone-1", hostname: "hub.example.com" },
    ]);
  });

  it("uses the apex when the hostname is left empty, and lists only the account's zones", async () => {
    cf.setCloudflareTarget.mockResolvedValue({});
    const { user } = await connectFirst();
    const domain = step(/2\. Domain/);
    await pickOption(user, "Account", "Other account", domain);
    // The only zone of acc-2 is picked for you.
    expect(within(domain).getByText(".other.net")).toBeTruthy();
    await user.click(button(domain, "Save domain"));
    await waitFor(() => expect(cf.setCloudflareTarget).toHaveBeenCalledTimes(1));
    expect(cf.setCloudflareTarget.mock.calls[0]).toEqual([
      { accountId: "acc-2", zoneId: "zone-3", hostname: "other.net" },
    ]);
  });

  it("rejects an invalid hostname before calling the API", async () => {
    const { user } = await connectFirst();
    const domain = step(/2\. Domain/);
    await pickOption(user, "Account", "Other account", domain);
    await user.type(within(domain).getByLabelText("Hostname"), "bad_name");
    expect(within(domain).getByRole("alert").textContent).toContain("Letters, digits and dashes");
    expect(isDisabled(button(domain, "Save domain"))).toBe(true);
    expect(cf.setCloudflareTarget).not.toHaveBeenCalled();
  });

  it("shows the API error when the target is refused", async () => {
    cf.setCloudflareTarget.mockRejectedValue(new Error("Hostname is already in use"));
    const { user } = await connectFirst();
    const domain = step(/2\. Domain/);
    await pickOption(user, "Account", "Other account", domain);
    await user.click(button(domain, "Save domain"));
    expect(await within(domain).findByText("Hostname is already in use")).toBeTruthy();
  });

  it("after a reload, asks for the token again to list accounts and zones", async () => {
    cf.cloudflareSetup.mockResolvedValue(CONNECTED);
    cf.connectCloudflare.mockResolvedValue(CHOICES);
    const { user } = renderSetup();
    const domain = await findStep(/2\. Domain/);
    expect(stepperStates()).toEqual(["done", "current", "pending", "pending", "pending"]);
    await user.click(button(domain, "Enter token again"));
    const dialog = await findDialog("Enter the API token again");
    const field = within(dialog).getByLabelText("API token") as HTMLInputElement;
    expect(field.type).toBe("password");
    await user.type(field, "tok-again");
    await user.click(within(dialog).getByRole("button", { name: "Load accounts and zones" }));
    await waitForNoDialog();
    expect(cf.connectCloudflare.mock.calls[0]).toEqual(["tok-again"]);
    await waitFor(() => expectPresent(within(step(/2\. Domain/)).queryByRole("button", { name: /^Account/ })));
  });

  it("disconnects only after confirming", async () => {
    cf.cloudflareSetup.mockResolvedValue(TARGET_SET);
    cf.disconnectCloudflare.mockResolvedValue(null);
    const { user } = renderSetup();
    const connect = await findStep(/1\. Connect/);
    expect(within(connect).getByText("Main account")).toBeTruthy();

    await user.click(button(connect, "Disconnect"));
    let dialog = await findDialog("Disconnect Cloudflare?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitForNoDialog();
    expect(cf.disconnectCloudflare).not.toHaveBeenCalled();

    await user.click(button(connect, "Disconnect"));
    dialog = await findDialog("Disconnect Cloudflare?");
    cf.cloudflareSetup.mockResolvedValue(NOT_CONNECTED);
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(cf.disconnectCloudflare).toHaveBeenCalledTimes(1));
    expect(cf.disconnectCloudflare.mock.calls[0]).toEqual([]);
    expect(await within(step(/1\. Connect/)).findByLabelText("API token")).toBeTruthy();
  });

  it("shows the error when disconnecting fails", async () => {
    cf.cloudflareSetup.mockResolvedValue(TARGET_SET);
    cf.disconnectCloudflare.mockRejectedValue(new Error("Token could not be deleted"));
    const { user } = renderSetup();
    const connect = await findStep(/1\. Connect/);
    await user.click(button(connect, "Disconnect"));
    const dialog = await findDialog("Disconnect Cloudflare?");
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    expect(await within(connect).findByText("Token could not be deleted")).toBeTruthy();
  });
});

describe("CloudflareSetupPage: target set", () => {
  beforeEach(() => {
    cf.cloudflareSetup.mockResolvedValue(TARGET_SET);
  });

  it("shows the domain and makes reachability the current step", async () => {
    renderSetup();
    const domain = await findStep(/2\. Domain/);
    expect(within(domain).getByText("hub.example.com")).toBeTruthy();
    expect(stepperStates()).toEqual(["done", "done", "current", "pending", "pending"]);
    const reach = step(/3\. Make it reachable/);
    expect(reach.getAttribute("aria-current")).toBe("step");
    expect(within(reach).getByRole("heading", { name: "Cloudflare Tunnel (recommended: no open ports)" })).toBeTruthy();
    expect(
      within(reach).getByRole("heading", { name: "DNS record (needs ports 80 and 443 and compose.tls.yaml)" }),
    ).toBeTruthy();
    expect(within(reach).getByText("Not created")).toBeTruthy();
    expect(within(reach).getByText("No record")).toBeTruthy();
    expect(isDisabled(button(reach, "Create tunnel"))).toBe(false);
    expect(isDisabled(button(step(/4\. Bot protection/), "Create Turnstile widget"))).toBe(true);
    expectAbsent(screen.queryByText(TUNNEL_COMMAND));
  });

  it("creates the tunnel with no body", async () => {
    cf.createCloudflareTunnel.mockResolvedValue({ status: "inactive" });
    const { user } = renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    await user.click(button(reach, "Create tunnel"));
    await waitFor(() => expect(cf.createCloudflareTunnel).toHaveBeenCalledTimes(1));
    expect(cf.createCloudflareTunnel.mock.calls[0]).toEqual([]);
  });

  it("shows the tunnel error from Cloudflare", async () => {
    cf.createCloudflareTunnel.mockRejectedValue(new Error("Cloudflare: Authentication error"));
    const { user } = renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    await user.click(button(reach, "Create tunnel"));
    expect(await within(reach).findByText("Cloudflare: Authentication error")).toBeTruthy();
  });

  it("creates the DNS record with the IP and proxied flag", async () => {
    cf.createCloudflareDns.mockResolvedValue({});
    const { user } = renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    await user.type(within(reach).getByLabelText("Server IP address"), "203.0.113.10");
    await user.click(button(reach, "Create DNS record"));
    await waitFor(() => expect(cf.createCloudflareDns).toHaveBeenCalledTimes(1));
    expect(cf.createCloudflareDns.mock.calls[0]).toEqual([{ ip: "203.0.113.10", proxied: true }]);
  });

  it("leaves the IP out when empty and sends proxied false when unticked", async () => {
    cf.createCloudflareDns.mockResolvedValue({});
    const { user } = renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    await user.click(within(reach).getByRole("checkbox", { name: "Proxy through Cloudflare" }));
    await user.click(button(reach, "Create DNS record"));
    await waitFor(() => expect(cf.createCloudflareDns).toHaveBeenCalledTimes(1));
    expect(cf.createCloudflareDns.mock.calls[0]).toEqual([{ proxied: false }]);
  });

  it("shows the DNS error", async () => {
    cf.createCloudflareDns.mockRejectedValue(new Error("Record already exists"));
    const { user } = renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    await user.click(button(reach, "Create DNS record"));
    expect(await within(reach).findByText("Record already exists")).toBeTruthy();
  });

  it("shows a DNS record and the TLS command once it exists", async () => {
    cf.cloudflareSetup.mockResolvedValue({
      ...TARGET_SET,
      dns: { id: "rec-1", type: "A", content: "203.0.113.10", proxied: true },
    });
    renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    expect(within(reach).getByText("Proxied")).toBeTruthy();
    expect(within(reach).getByText("docker compose -f compose.yaml -f compose.tls.yaml up -d")).toBeTruthy();
    expect(stepperStates()).toEqual(["done", "done", "done", "current", "pending"]);
  });
});

describe("CloudflareSetupPage: tunnel done", () => {
  it("shows the tunnel status and the exact command once the token is written", async () => {
    cf.cloudflareSetup.mockResolvedValue(TUNNEL_DONE);
    renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    expect(within(reach).getByText("healthy")).toBeTruthy();
    expect(within(reach).getByText(TUNNEL_COMMAND)).toBeTruthy();
    expect(stepperStates()).toEqual(["done", "done", "done", "current", "pending"]);
    expect(isDisabled(button(step(/4\. Bot protection/), "Create Turnstile widget"))).toBe(false);
  });

  it("warns instead of showing the command when the token was not written", async () => {
    cf.cloudflareSetup.mockResolvedValue({ ...TUNNEL_DONE, tunnelTokenWritten: false });
    renderSetup();
    const reach = await findStep(/3\. Make it reachable/);
    expectAbsent(within(reach).queryByText(TUNNEL_COMMAND));
    expect(within(reach).getByText(/its token was not written/)).toBeTruthy();
  });

  it("creates the Turnstile widget with no body", async () => {
    cf.cloudflareSetup.mockResolvedValue(TUNNEL_DONE);
    cf.createCloudflareTurnstile.mockResolvedValue({});
    const { user } = renderSetup();
    const bot = await findStep(/4\. Bot protection/);
    await user.click(button(bot, "Create Turnstile widget"));
    await waitFor(() => expect(cf.createCloudflareTurnstile).toHaveBeenCalledTimes(1));
    expect(cf.createCloudflareTurnstile.mock.calls[0]).toEqual([]);
  });

  it("shows the Turnstile error", async () => {
    cf.cloudflareSetup.mockResolvedValue(TUNNEL_DONE);
    cf.createCloudflareTurnstile.mockRejectedValue(new Error("Widget limit reached"));
    const { user } = renderSetup();
    const bot = await findStep(/4\. Bot protection/);
    await user.click(button(bot, "Create Turnstile widget"));
    expect(await within(bot).findByText("Widget limit reached")).toBeTruthy();
  });
});

describe("CloudflareSetupPage: all done", () => {
  it("shows the summary, Turnstile on with its site key, and the next steps", async () => {
    cf.cloudflareSetup.mockResolvedValue(ALL_DONE);
    renderSetup();
    const summary = await screen.findByRole("region", { name: "Setup summary" });
    expect(within(summary).getByText("Cloudflare is set up")).toBeTruthy();
    expect(within(summary).getByText("https://hub.example.com")).toBeTruthy();
    expect(within(summary).getByText("Cloudflare Tunnel (healthy)")).toBeTruthy();

    const bot = step(/4\. Bot protection/);
    expect(within(bot).getByText("On")).toBeTruthy();
    expect(within(bot).getByText("0x4AAAAAAA-site")).toBeTruthy();
    expectAbsent(within(bot).queryByRole("button", { name: "Create Turnstile widget" }));

    const finish = step(/5\. Finish/);
    expect(
      within(finish).getByText("PUBLIC_URL=https://hub.example.com TURNSTILE_SITE_KEY=0x4AAAAAAA-site", {
        normalizer: (text) => text.replace(/\s+/g, " ").trim(),
      }),
    ).toBeTruthy();
    expect(within(finish).getByText("docker compose up -d")).toBeTruthy();
    expect(within(finish).getByRole("button", { name: "Copy .env lines" })).toBeTruthy();
    expect(within(finish).getByRole("button", { name: "Copy command 1" })).toBeTruthy();
  });

  it("warns that sign-in on the new address needs .env updated while the URL differs", async () => {
    cf.cloudflareSetup.mockResolvedValue(ALL_DONE);
    renderSetup();
    const finish = await findStep(/5\. Finish/);
    expect(within(finish).getByText("Sign-in on the new address works after you update .env and restart.")).toBeTruthy();
    expect(within(finish).getByText(/still uses http:\/\/localhost:8080/)).toBeTruthy();
    expect(stepperStates()).toEqual(["done", "done", "done", "done", "current"]);
  });

  it("drops the warning and marks every step done once the public URL matches", async () => {
    cf.cloudflareSetup.mockResolvedValue({
      ...ALL_DONE,
      publicUrl: "https://hub.example.com",
      publicUrlMatchesHostname: true,
    });
    renderSetup();
    const finish = await findStep(/5\. Finish/);
    expectAbsent(within(finish).queryByText(/Sign-in on the new address/));
    expect(stepperStates()).toEqual(["done", "done", "done", "done", "done"]);
  });
});
