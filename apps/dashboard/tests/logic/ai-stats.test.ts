import { describe, expect, it } from "bun:test";

import type { AiStatsReport } from "@/api";
import {
  bucketStarts,
  formatCount,
  formatMs,
  formatShare,
  formatUsd,
  OTHER,
  rankedModels,
  seriesTable,
} from "@/lib/ai-stats";

function report(series: AiStatsReport["series"], overrides: Partial<AiStatsReport> = {}): AiStatsReport {
  return {
    days: 1,
    bucket: "hour",
    since: "2026-12-15T09:30:00.000Z",
    until: "2026-12-15T12:10:00.000Z",
    totals: {
      calls: 0,
      succeeded: 0,
      failed: 0,
      fallbacks: 0,
      streamed: 0,
      fromWorkflows: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      avgLatencyMs: null,
      p50LatencyMs: null,
      p95LatencyMs: null,
    },
    models: [],
    providers: [],
    series,
    errors: [],
    ...overrides,
  };
}

const point = (bucket: string, model: string, calls: number, tokens = calls * 10, costUsd = calls / 100) => ({
  bucket,
  model,
  calls,
  failed: 0,
  tokens,
  costUsd,
});

describe("formatters", () => {
  it("formats counts, money, latency and shares", () => {
    expect(formatCount(9999)).toBe("9,999");
    expect(formatCount(1_200_000)).toBe("1.2M");
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.00123)).toBe("$0.0012");
    expect(formatUsd(3.5)).toBe("$3.50");
    expect(formatUsd(1234.4)).toBe("$1,234");
    expect(formatMs(null)).toBe("None");
    expect(formatMs(850)).toBe("850ms");
    expect(formatMs(12_340)).toBe("12.3s");
    expect(formatShare(1, 0)).toBe("None");
    expect(formatShare(99, 100)).toBe("99.0%");
    expect(formatShare(100, 100)).toBe("100%");
  });
});

describe("series helpers", () => {
  it("lists every hour or day of the range, so quiet ones show as zero", () => {
    expect(bucketStarts("2026-12-15T09:30:00Z", "2026-12-15T12:10:00Z", "hour")).toEqual([
      "2026-12-15T09:00:00Z",
      "2026-12-15T10:00:00Z",
      "2026-12-15T11:00:00Z",
      "2026-12-15T12:00:00Z",
    ]);
    expect(bucketStarts("2026-12-13T09:30:00Z", "2026-12-15T12:10:00Z", "day")).toEqual([
      "2026-12-13T00:00:00Z",
      "2026-12-14T00:00:00Z",
      "2026-12-15T00:00:00Z",
    ]);
  });

  it("fills a row per bucket and keeps the colour order by calls whatever the measure", () => {
    const data = report([
      point("2026-12-15T10:00:00Z", "small", 1, 5000),
      point("2026-12-15T10:00:00Z", "big", 9, 10),
      point("2026-12-15T11:00:00Z", "big", 3, 10),
    ]);
    expect(rankedModels(data, "tokens")).toEqual(["small", "big"]);
    const table = seriesTable(data, "tokens");
    expect(table.keys).toEqual(["big", "small"]);
    expect(table.rows.map((row) => [row.bucket, row.big, row.small])).toEqual([
      ["2026-12-15T09:00:00Z", 0, 0],
      ["2026-12-15T10:00:00Z", 10, 5000],
      ["2026-12-15T11:00:00Z", 10, 0],
      ["2026-12-15T12:00:00Z", 0, 0],
    ]);
  });

  it("folds models past the series limit into Other", () => {
    const data = report(
      ["a", "b", "c", "d", "e", "f"].map((model, index) => point("2026-12-15T10:00:00Z", model, 10 - index)),
    );
    const table = seriesTable(data, "calls");
    expect(table.keys).toEqual(["a", "b", "c", "d", OTHER]);
    const row = table.rows.find((entry) => entry.bucket === "2026-12-15T10:00:00Z")!;
    expect(row[OTHER]).toBe(6 + 5);
  });
});
