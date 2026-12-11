import { beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { screen, waitFor, within } from "@testing-library/react";

import type { AiChatResult, AiModels, AiProvider, UsageReport } from "@/api";
import { AiPage, canUseScope, isTenantAdmin } from "@/dashboard/ai-page";
import {
  adminSession,
  apiKeySession,
  deferred,
  expectAbsent,
  fakeClient,
  findDialog,
  findTable,
  memberSession,
  noTenantSession,
  pickOption,
  pickRowAction,
  quietQueryErrors,
  renderPage,
  rowTexts,
  table,
  waitForNoDialog,
  type FakeClient,
} from "./render-page";

setDefaultTimeout(30_000);
quietQueryErrors();

function provider(overrides: Partial<AiProvider> = {}): AiProvider {
  return {
    id: "prov-1",
    name: "claude-main",
    type: "anthropic",
    priority: 0,
    enabled: true,
    config: {},
    hasSecret: true,
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

const MODELS: AiModels = {
  defaultModel: "anthropic/claude-sonnet",
  providers: [
    { source: "tenant", name: "claude-main", type: "anthropic", models: ["claude-haiku"], defaultModel: "claude-sonnet" },
    { source: "platform", name: "platform-openai", type: "openai", models: [], defaultModel: null },
  ],
};

const USAGE: UsageReport = {
  days: 30,
  rows: [
    { kind: "ai", provider: "claude-main", model: "claude-sonnet", units: 1200, failures: 3, inputTokens: 1000, outputTokens: 500, costUsd: 0.12345 },
    { kind: "email", provider: null, model: null, units: 7, failures: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
  ],
  daily: [],
  aiTokens: { used: 1500, limit: 100000, resetAt: "2026-12-12T00:00:00Z" },
};

const PROVIDERS = "AI providers";
const USAGE_TABLE = "Usage, last 30 days";

let fake: FakeClient;

beforeEach(() => {
  fake = fakeClient();
  fake.mocks.aiProviders.mockResolvedValue({ providers: [provider()] });
  fake.mocks.aiModels.mockResolvedValue(MODELS);
  fake.mocks.usageReport.mockResolvedValue(USAGE);
});

function renderAi(session = adminSession()) {
  return renderPage(<AiPage cacheKey="test" client={fake.client} session={session} />);
}

describe("session helpers", () => {
  it("tell admins and scopes apart for each kind of session", () => {
    expect(isTenantAdmin(adminSession())).toBe(true);
    expect(canUseScope(adminSession(), "ai:invoke")).toBe(true);
    expect(isTenantAdmin(memberSession())).toBe(false);
    expect(canUseScope(memberSession(), "ai:invoke")).toBe(false);
    expect(canUseScope(apiKeySession(["ai:invoke"]), "ai:invoke")).toBe(true);
    expect(canUseScope(apiKeySession(["*"]), "ai:invoke")).toBe(true);
    expect(canUseScope(apiKeySession([], "owner"), "ai:invoke")).toBe(false);
  });
});

describe("AiPage: providers", () => {
  it("asks for a tenant when none is selected", () => {
    renderAi(noTenantSession());
    expect(screen.getByText("Select or create a tenant first.")).toBeTruthy();
  });

  it("shows a loading skeleton, then the providers", async () => {
    const pending = deferred<{ providers: AiProvider[] }>();
    fake.mocks.aiProviders.mockReturnValue(pending.promise);
    fake.mocks.usageReport.mockReturnValue(new Promise(() => {}));
    const { container } = renderAi();
    await waitFor(() => expect(container.querySelectorAll('[aria-busy="true"]').length).toBe(2));
    pending.resolve({
      providers: [
        provider({
          config: { baseUrl: "https://proxy.example.com", models: ["a", "b"], defaultModel: "a" },
          priority: 2,
        }),
      ],
    });
    await findTable(PROVIDERS);
    const [row] = rowTexts(PROVIDERS);
    expect(row).toContain("claude-main");
    expect(row).toContain("Anthropic");
    expect(row).toContain("https://proxy.example.com");
    expect(row).toContain("a, b");
    expect(row).toContain("Default: a");
    expect(row).toContain("Enabled");
  });

  it("shows the empty state, whose button opens the add form", async () => {
    fake.mocks.aiProviders.mockResolvedValue({ providers: [] });
    const { user } = renderAi();
    expect(await screen.findByText("No AI providers yet")).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Add provider" });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[1]!);
    expect(await findDialog("Add AI provider")).toBeTruthy();
  });

  it("shows an error alert when the providers query fails", async () => {
    fake.mocks.aiProviders.mockRejectedValue(new Error("Providers down"));
    renderAi();
    expect(await screen.findByText("Providers down")).toBeTruthy();
  });

  it("gives a tenant admin the Add button and row menus", async () => {
    renderAi();
    await findTable(PROVIDERS);
    expect(screen.getByRole("button", { name: "Add provider" })).toBeTruthy();
    expect(within(table(PROVIDERS)).getByRole("button", { name: "Actions for claude-main" })).toBeTruthy();
  });

  it("hides the providers from a member and never loads them", async () => {
    renderAi(memberSession());
    await findTable(USAGE_TABLE);
    expectAbsent(screen.queryByText("AI providers"));
    expectAbsent(screen.queryByRole("button", { name: "Add provider" }));
    expectAbsent(screen.queryByRole("button", { name: /Actions for/ }));
    expect(fake.mocks.aiProviders).not.toHaveBeenCalled();
  });

  it("adds a provider with the exact payload, then closes and refreshes", async () => {
    fake.mocks.createAiProvider.mockResolvedValue(provider({ id: "prov-2", name: "router" }));
    const { user } = renderAi();
    await findTable(PROVIDERS);
    await user.click(screen.getByRole("button", { name: "Add provider" }));
    const dialog = await findDialog("Add AI provider");

    const submit = within(dialog).getByRole("button", { name: "Add provider" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(within(dialog).getByText("Claude via the Anthropic API.")).toBeTruthy();

    await pickOption(user, "Provider type", "OpenAI-compatible", dialog);
    expect(within(dialog).getByText(/OpenAI or any OpenAI-compatible server/)).toBeTruthy();

    await user.type(within(dialog).getByLabelText(/^Name/), " router ");
    expect(submit.disabled).toBe(true); // still needs the key
    await user.clear(within(dialog).getByLabelText(/^Priority/));
    await user.type(within(dialog).getByLabelText(/^Priority/), "5");
    await user.type(within(dialog).getByLabelText(/^Base URL/), " https://openrouter.ai/api/v1 ");
    await user.type(within(dialog).getByLabelText(/^Allowed models/), "llama-4, , qwen-3 ");
    await user.type(within(dialog).getByLabelText(/^Default model/), "llama-4");
    await user.type(within(dialog).getByLabelText(/^API key/), "sk-or");
    expect(submit.disabled).toBe(false);

    fake.mocks.aiProviders.mockResolvedValue({ providers: [provider(), provider({ id: "prov-2", name: "router" })] });
    await user.click(submit);

    await waitFor(() => expect(fake.mocks.createAiProvider).toHaveBeenCalledTimes(1));
    expect(fake.mocks.createAiProvider.mock.calls[0]![0]).toEqual({
      name: "router",
      type: "openai",
      priority: 5,
      secret: "sk-or",
      config: { baseUrl: "https://openrouter.ai/api/v1", defaultModel: "llama-4", models: ["llama-4", "qwen-3"] },
    });
    await waitForNoDialog();
    await waitFor(() => expect(fake.mocks.aiProviders).toHaveBeenCalledTimes(2));
    expect(fake.mocks.aiModels).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(rowTexts(PROVIDERS).some((row) => row.includes("router"))).toBe(true));
  });

  it("keeps the add modal open and shows the server error", async () => {
    fake.mocks.createAiProvider.mockRejectedValue(new Error("Invalid API key"));
    const { user } = renderAi();
    await findTable(PROVIDERS);
    await user.click(screen.getByRole("button", { name: "Add provider" }));
    const dialog = await findDialog("Add AI provider");
    await user.type(within(dialog).getByLabelText(/^Name/), "x");
    await user.type(within(dialog).getByLabelText(/^API key/), "bad");
    await user.click(within(dialog).getByRole("button", { name: "Add provider" }));
    expect(await within(dialog).findByText("Invalid API key")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add AI provider" })).toBeTruthy();
  });

  it("pre-fills the edit form, keeps pricing, and omits an empty secret", async () => {
    const pricing = { "claude-sonnet": { inputPerMTok: 3, outputPerMTok: 15 } };
    fake.mocks.aiProviders.mockResolvedValue({
      providers: [
        provider({
          type: "openai",
          priority: 2,
          config: { baseUrl: "https://x.example.com", models: ["m1", "m2"], defaultModel: "m1", pricing },
        }),
      ],
    });
    fake.mocks.updateAiProvider.mockResolvedValue(provider());
    const { user } = renderAi();
    await findTable(PROVIDERS);
    await pickRowAction(user, PROVIDERS, "claude-main", "Edit");
    const dialog = await findDialog("Edit claude-main");

    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("claude-main");
    expect((within(dialog).getByLabelText(/^Priority/) as HTMLInputElement).value).toBe("2");
    expect((within(dialog).getByLabelText(/^Base URL/) as HTMLInputElement).value).toBe("https://x.example.com");
    expect((within(dialog).getByLabelText(/^Allowed models/) as HTMLInputElement).value).toBe("m1, m2");
    expect((within(dialog).getByLabelText(/^Default model/) as HTMLInputElement).value).toBe("m1");
    expect((within(dialog).getByLabelText(/^API key/) as HTMLInputElement).value).toBe("");
    expect(within(dialog).getByText("The type can't be changed after creation.")).toBeTruthy();
    const typeTrigger = within(dialog).getByRole("button", { name: /^Provider type/ });
    expect(typeTrigger.textContent).toContain("OpenAI-compatible");
    expect(typeTrigger.hasAttribute("disabled") || typeTrigger.getAttribute("aria-disabled") === "true" || typeTrigger.hasAttribute("data-disabled")).toBe(true);

    await user.clear(within(dialog).getByLabelText(/^Default model/));
    await user.type(within(dialog).getByLabelText(/^Default model/), "m2");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(fake.mocks.updateAiProvider).toHaveBeenCalledTimes(1));
    const [id, input] = fake.mocks.updateAiProvider.mock.calls[0]!;
    expect(id).toBe("prov-1");
    expect(input).toEqual({
      name: "claude-main",
      priority: 2,
      config: { pricing, baseUrl: "https://x.example.com", defaultModel: "m2", models: ["m1", "m2"] },
    });
    expect("secret" in input).toBe(false);
    expect("type" in input).toBe(false);
    await waitForNoDialog();
  });

  it("sends a new key typed in the edit form", async () => {
    fake.mocks.updateAiProvider.mockResolvedValue(provider());
    const { user } = renderAi();
    await findTable(PROVIDERS);
    await pickRowAction(user, PROVIDERS, "claude-main", "Edit");
    const dialog = await findDialog("Edit claude-main");
    await user.type(within(dialog).getByLabelText(/^API key/), "sk-new");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(fake.mocks.updateAiProvider).toHaveBeenCalledTimes(1));
    expect(fake.mocks.updateAiProvider.mock.calls[0]![1]).toEqual({ name: "claude-main", priority: 0, config: {}, secret: "sk-new" });
  });

  it("keeps the edit modal open and shows the server error", async () => {
    fake.mocks.updateAiProvider.mockRejectedValue(new Error("Conflict"));
    const { user } = renderAi();
    await findTable(PROVIDERS);
    await pickRowAction(user, PROVIDERS, "claude-main", "Edit");
    const dialog = await findDialog("Edit claude-main");
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByText("Conflict")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Edit claude-main" })).toBeTruthy();
  });

  it("opens a clean add form after an edit", async () => {
    const { user } = renderAi();
    await findTable(PROVIDERS);
    await pickRowAction(user, PROVIDERS, "claude-main", "Edit");
    let dialog = await findDialog("Edit claude-main");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitForNoDialog();
    await user.click(screen.getByRole("button", { name: "Add provider" }));
    dialog = await findDialog("Add AI provider");
    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("");
  });

  it("disables and enables providers from the row menu", async () => {
    fake.mocks.aiProviders.mockResolvedValue({
      providers: [provider(), provider({ id: "prov-2", name: "backup", enabled: false })],
    });
    fake.mocks.updateAiProvider.mockResolvedValue(provider());
    const { user } = renderAi();
    await findTable(PROVIDERS);
    expect(rowTexts(PROVIDERS)[1]).toContain("Disabled");
    await pickRowAction(user, PROVIDERS, "claude-main", "Disable");
    await waitFor(() => expect(fake.mocks.updateAiProvider).toHaveBeenCalledWith("prov-1", { enabled: false }));
    await pickRowAction(user, PROVIDERS, "backup", "Enable");
    await waitFor(() => expect(fake.mocks.updateAiProvider).toHaveBeenCalledWith("prov-2", { enabled: true }));
  });

  it("asks before deleting: cancel keeps the provider, confirm removes it", async () => {
    fake.mocks.removeAiProvider.mockResolvedValue({ deleted: true });
    const { user } = renderAi();
    await findTable(PROVIDERS);

    await pickRowAction(user, PROVIDERS, "claude-main", "Delete");
    let dialog = await findDialog("Delete claude-main?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitForNoDialog();
    expect(fake.mocks.removeAiProvider).not.toHaveBeenCalled();

    await pickRowAction(user, PROVIDERS, "claude-main", "Delete");
    dialog = await findDialog("Delete claude-main?");
    await user.click(within(dialog).getByRole("button", { name: "Delete provider" }));
    await waitFor(() => expect(fake.mocks.removeAiProvider).toHaveBeenCalledWith("prov-1"));
    await waitFor(() => expect(fake.mocks.aiProviders).toHaveBeenCalledTimes(2));
  });
});

describe("AiPage: playground", () => {
  const result: AiChatResult = {
    text: "Hello there",
    model: "claude-sonnet",
    provider: "anthropic",
    providerName: "claude-main",
    source: "tenant",
    finishReason: "end_turn",
    usage: { inputTokens: 1234, outputTokens: 56, totalTokens: 1290 },
    costUsd: 0.0012,
    latencyMs: 321,
    attempts: [{ provider: "other", model: "x", error: "429" }],
  };

  it("lists available providers and model suggestions", async () => {
    const { container } = renderAi();
    expect(await screen.findByText("Available: claude-main (tenant), platform-openai (platform)")).toBeTruthy();
    const options = [...container.querySelectorAll("#ai-model-suggestions option")].map((option) => option.getAttribute("value"));
    expect(options).toEqual(["anthropic/claude-sonnet", "claude-main/claude-sonnet", "claude-main/claude-haiku"]);
    expect(screen.getByLabelText("Model").getAttribute("placeholder")).toBe("anthropic/claude-sonnet");
  });

  it("runs a prompt with the exact input and shows the result", async () => {
    fake.mocks.aiChat.mockResolvedValue(result);
    const { user } = renderAi();
    const run = screen.getByRole("button", { name: "Run prompt" }) as HTMLButtonElement;
    expect(run.disabled).toBe(true); // no prompt yet

    await user.type(screen.getByLabelText("Model"), " claude-main/claude-haiku ");
    await user.type(screen.getByLabelText("System prompt"), "Be brief.");
    await user.type(screen.getByLabelText("Prompt"), "Say hello");
    expect(run.disabled).toBe(false);
    await user.click(run);

    await waitFor(() => expect(fake.mocks.aiChat).toHaveBeenCalledTimes(1));
    expect(fake.mocks.aiChat.mock.calls[0]![0]).toEqual({
      model: "claude-main/claude-haiku",
      system: "Be brief.",
      prompt: "Say hello",
      json: false,
    });
    expect(await screen.findByText("Hello there")).toBeTruthy();
    expect(screen.getByText(`${(1234).toLocaleString()} in / 56 out`)).toBeTruthy();
    expect(screen.getByText("321 ms")).toBeTruthy();
    expect(screen.getByText("$0.001200")).toBeTruthy();
    expect(screen.getByText("1 fallback(s)")).toBeTruthy();
  });

  it("omits an empty model and system prompt and asks for JSON when ticked", async () => {
    fake.mocks.aiChat.mockResolvedValue({ ...result, json: { ok: true }, costUsd: null, attempts: [] });
    const { user } = renderAi();
    await user.type(screen.getByLabelText("Prompt"), "Give JSON");
    await user.click(screen.getByRole("checkbox", { name: "JSON output" }));
    await user.click(screen.getByRole("button", { name: "Run prompt" }));
    await waitFor(() => expect(fake.mocks.aiChat).toHaveBeenCalledTimes(1));
    expect(fake.mocks.aiChat.mock.calls[0]![0]).toEqual({ prompt: "Give JSON", json: true });
    expect(
      await screen.findByText((_, element) => element?.tagName === "PRE" && element.textContent === JSON.stringify({ ok: true }, null, 2)),
    ).toBeTruthy();
    expectAbsent(screen.queryByText(/fallback/));
  });

  it("shows a failed run as an error", async () => {
    fake.mocks.aiChat.mockRejectedValue(new Error("Token limit reached"));
    const { user } = renderAi();
    await user.type(screen.getByLabelText("Prompt"), "Hi");
    await user.click(screen.getByRole("button", { name: "Run prompt" }));
    expect(await screen.findByText("Token limit reached")).toBeTruthy();
  });

  it("blocks a member without the ai:invoke scope", async () => {
    const { user } = renderAi(memberSession());
    expect(screen.getByText(/This session can't call the AI gateway/)).toBeTruthy();
    await user.type(screen.getByLabelText("Prompt"), "Hi");
    expect((screen.getByRole("button", { name: "Run prompt" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fake.mocks.aiChat).not.toHaveBeenCalled();
  });

  it("blocks a tenant-admin API key without the scope", () => {
    renderAi(apiKeySession(["services:invoke"], "admin"));
    expect(screen.getByText(/This session can't call the AI gateway/)).toBeTruthy();
  });

  it("lets an API key with ai:invoke run prompts but not manage providers", async () => {
    fake.mocks.aiChat.mockResolvedValue(result);
    const { user } = renderAi(apiKeySession(["ai:invoke"]));
    expectAbsent(screen.queryByText(/This session can't call the AI gateway/));
    expectAbsent(screen.queryByRole("button", { name: "Add provider" }));
    await user.type(screen.getByLabelText("Prompt"), "Hi");
    await user.click(screen.getByRole("button", { name: "Run prompt" }));
    await waitFor(() => expect(fake.mocks.aiChat).toHaveBeenCalledTimes(1));
  });

  it("shows a models error", async () => {
    fake.mocks.aiModels.mockRejectedValue(new Error("Models unavailable"));
    renderAi();
    expect(await screen.findByText("Models unavailable")).toBeTruthy();
    expect(screen.getByText("No AI providers are available to this tenant yet.")).toBeTruthy();
  });
});

describe("AiPage: usage", () => {
  it("lists usage rows with totals and the token window", async () => {
    renderAi(memberSession());
    await findTable(USAGE_TABLE);
    const [ai, email] = rowTexts(USAGE_TABLE);
    expect(ai).toContain("ai");
    expect(ai).toContain("claude-main");
    expect(ai).toContain("claude-sonnet");
    expect(ai).toContain((1200).toLocaleString());
    expect(ai).toContain((1500).toLocaleString());
    expect(ai).toContain("$0.1235");
    expect(email).toContain("email");
    expect(email).toContain("None");
    expect(
      screen.getByText(`AI tokens in the current 24h window: ${(1500).toLocaleString()} of ${(100000).toLocaleString()}`),
    ).toBeTruthy();
    expect(fake.mocks.usageReport).toHaveBeenCalledWith(30);
  });

  it("says when there is no token cap", async () => {
    fake.mocks.usageReport.mockResolvedValue({ ...USAGE, aiTokens: { used: 5, limit: 0, resetAt: "" } });
    renderAi();
    expect(await screen.findByText("AI tokens in the current 24h window: 5 (no cap)")).toBeTruthy();
  });

  it("shows the empty state", async () => {
    fake.mocks.usageReport.mockResolvedValue({ ...USAGE, rows: [] });
    renderAi();
    expect(await screen.findByText("No usage recorded yet")).toBeTruthy();
  });

  it("shows an error alert when the usage query fails", async () => {
    fake.mocks.usageReport.mockRejectedValue(new Error("Usage down"));
    renderAi();
    expect(await screen.findByText("Usage down")).toBeTruthy();
  });
});
