import type { AiStatsReport } from "../api";

export type AiMetric = "calls" | "tokens" | "cost";

/** Series beyond this many are folded into "Other": more hues stop being readable. */
export const MAX_SERIES = 5;
export const OTHER = "Other";

const HOUR = 3600_000;

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en");

export function formatCount(value: number): string {
  return Math.abs(value) >= 10_000 ? compact.format(value) : whole.format(value);
}

export function formatUsd(value: number): string {
  if (value === 0) return "$0";
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
  if (Math.abs(value) < 100) return `$${value.toFixed(2)}`;
  return `$${whole.format(Math.round(value))}`;
}

export function formatMs(value: number | null): string {
  if (value === null) return "None";
  return value >= 10_000 ? `${(value / 1000).toFixed(1)}s` : `${whole.format(value)}ms`;
}

/** Share as a percentage with one decimal; "None" when there is nothing to divide. */
export function formatShare(part: number, total: number): string {
  if (total === 0) return "None";
  const share = (part / total) * 100;
  return `${share >= 99.95 || share === 0 ? share.toFixed(0) : share.toFixed(1)}%`;
}

export function metricValue(point: { calls: number; tokens: number; costUsd: number }, metric: AiMetric): number {
  return metric === "calls" ? point.calls : metric === "tokens" ? point.tokens : point.costUsd;
}

export function formatMetric(value: number, metric: AiMetric): string {
  return metric === "cost" ? formatUsd(value) : formatCount(value);
}

/** Every bucket start from `since` to `until`, so quiet hours and days show as zero, not as gaps. */
export function bucketStarts(since: string, until: string, bucket: AiStatsReport["bucket"]): string[] {
  const step = bucket === "hour" ? HOUR : 24 * HOUR;
  const start = new Date(since);
  if (bucket === "hour") start.setUTCMinutes(0, 0, 0);
  else start.setUTCHours(0, 0, 0, 0);
  const end = new Date(until).getTime();
  const out: string[] = [];
  for (let at = start.getTime(); at <= end; at += step) {
    out.push(new Date(at).toISOString().replace(".000Z", "Z"));
  }
  return out;
}

const hourLabel = new Intl.DateTimeFormat("en", { hour: "numeric", timeZone: "UTC" });
const dayLabel = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

export function bucketLabel(iso: string, bucket: AiStatsReport["bucket"]): string {
  const date = new Date(iso);
  return bucket === "hour" ? hourLabel.format(date) : dayLabel.format(date);
}

/** Models ranked by the metric over the whole range: the order series colours follow. */
export function rankedModels(report: AiStatsReport, metric: AiMetric): string[] {
  const totals = new Map<string, number>();
  for (const point of report.series) {
    totals.set(point.model, (totals.get(point.model) ?? 0) + metricValue(point, metric));
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([model]) => model);
}

/**
 * Rows for a stacked chart: one per bucket, one key per model. Colour must
 * follow the model, not its rank in this metric, so the key order (and the
 * models that get their own series) come from calls, whatever the metric.
 */
export function seriesTable(
  report: AiStatsReport,
  metric: AiMetric,
  maxSeries = MAX_SERIES,
): { keys: string[]; rows: Array<Record<string, string | number>> } {
  const byCalls = rankedModels(report, "calls");
  const own = byCalls.length > maxSeries ? byCalls.slice(0, maxSeries - 1) : byCalls;
  const ownSet = new Set(own);
  const keys = byCalls.length > own.length ? [...own, OTHER] : own;
  const rows = new Map<string, Record<string, string | number>>();
  for (const bucket of bucketStarts(report.since, report.until, report.bucket)) {
    const row: Record<string, string | number> = { bucket, label: bucketLabel(bucket, report.bucket) };
    for (const key of keys) row[key] = 0;
    rows.set(bucket, row);
  }
  for (const point of report.series) {
    const row = rows.get(point.bucket);
    if (!row) continue;
    const key = ownSet.has(point.model) ? point.model : OTHER;
    row[key] = Number(row[key] ?? 0) + metricValue(point, metric);
  }
  return { keys, rows: [...rows.values()] };
}
