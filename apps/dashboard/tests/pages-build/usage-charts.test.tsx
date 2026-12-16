import { beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { screen, waitFor } from "@testing-library/react";

import type { UsageReport } from "@/api";
import { ChannelUsagePanel, dailyByKind } from "@/dashboard/usage-charts";
import { fakeClient, findTable, quietQueryErrors, renderPage, rowTexts, type FakeClient } from "./render-page";

setDefaultTimeout(30_000);
quietQueryErrors();

const USAGE: UsageReport = {
  days: 30,
  rows: [
    { kind: "ai", provider: "claude-main", model: "claude-sonnet", units: 1200, failures: 3, inputTokens: 1000, outputTokens: 500, costUsd: 0.12345 },
    { kind: "email", provider: "smtp", model: null, units: 7, failures: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
  ],
  daily: [{ day: "2026-12-15", kind: "email", units: 7, tokens: 0 }],
  aiTokens: { used: 1500, limit: 100000, resetAt: "2026-12-16T00:00:00Z" },
};

let fake: FakeClient;
beforeEach(() => {
  fake = fakeClient();
  fake.mocks.usageReport.mockResolvedValue(USAGE);
});

describe("ChannelUsagePanel", () => {
  it("shows totals per channel, the token window and every provider row", async () => {
    const { user } = renderPage(<ChannelUsagePanel cacheKey="test" client={fake.client} />);
    await findTable("Usage by provider");
    const [ai, email] = rowTexts("Usage by provider");
    expect(ai).toContain("AI calls");
    expect(ai).toContain("claude-sonnet");
    expect(ai).toContain("1,500");
    expect(ai).toContain("$0.12");
    expect(email).toContain("Emails");
    const tiles = screen.getAllByTestId("stat-tile").map((tile) => tile.textContent);
    expect(tiles).toContain("AI calls1,200");
    expect(tiles).toContain("Emails7");
    expect(screen.getByText(/AI tokens in the current 24h window: 1,500 of 100K/)).toBeTruthy();
    expect(fake.mocks.usageReport).toHaveBeenCalledWith(30);
    await user.click(screen.getByRole("radio", { name: "7d" }));
    await waitFor(() => expect(fake.mocks.usageReport).toHaveBeenCalledWith(7));
  });

  it("shows an error when usage fails to load", async () => {
    fake.mocks.usageReport.mockRejectedValue(new Error("Usage down"));
    renderPage(<ChannelUsagePanel cacheKey="test" client={fake.client} />);
    expect(await screen.findByText("Usage down")).toBeTruthy();
  });

  it("has one row per day and a zero for quiet channels", () => {
    const rows = dailyByKind({ ...USAGE, days: 3 }, new Date("2026-12-15T12:00:00Z"));
    expect(rows.map((row) => row.day)).toEqual(["2026-12-13", "2026-12-14", "2026-12-15"]);
    expect(rows[2]).toMatchObject({ Emails: 7, "AI calls": 0, Tasks: 0 });
  });
});
