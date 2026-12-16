import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import type { AiStatsReport, ApiClient } from "@/api";
import { BarList, ResourceTable, SectionCard, StatGrid, StatTile } from "@/components/kit";
import { StackedBarChart } from "@/components/kit/charts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  type AiMetric,
  formatCount,
  formatMetric,
  formatMs,
  formatShare,
  formatUsd,
  seriesTable,
} from "@/lib/ai-stats";

/** Ranges offered: 24 hours (hourly points), then daily. */
export const AI_RANGES = [
  { days: 1, label: "24h" },
  { days: 7, label: "7d" },
  { days: 30, label: "30d" },
  { days: 90, label: "90d" },
] as const;

const METRIC_LABELS: Record<AiMetric, string> = { calls: "Calls", tokens: "Tokens", cost: "Cost" };

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function ago(iso: string, now = Date.now()): string {
  const minutes = Math.round((Date.parse(iso) - now) / 60_000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return relative.format(hours, "hour");
  return relative.format(Math.round(hours / 24), "day");
}

function Tiles({ totals }: { totals: AiStatsReport["totals"] }) {
  const tokens = totals.inputTokens + totals.outputTokens;
  const failRate = totals.calls ? totals.failed / totals.calls : 0;
  return (
    <StatGrid>
      <StatTile hint={`${formatCount(totals.streamed)} streamed, ${formatCount(totals.fromWorkflows)} from workflows`} label="Calls" value={formatCount(totals.calls)} />
      <StatTile
        hint={`${formatCount(totals.failed)} failed`}
        label="Success rate"
        tone={failRate > 0.05 ? "bad" : "default"}
        value={formatShare(totals.succeeded, totals.calls)}
      />
      <StatTile
        hint={`${formatCount(totals.inputTokens)} in, ${formatCount(totals.outputTokens)} out`}
        label="Tokens"
        value={formatCount(tokens)}
      />
      <StatTile hint={tokens ? `${formatUsd((totals.costUsd / tokens) * 1_000_000)} per 1M tokens` : "Priced models only"} label="Cost" value={formatUsd(totals.costUsd)} />
      <StatTile hint={`p50 ${formatMs(totals.p50LatencyMs)}, avg ${formatMs(totals.avgLatencyMs)}`} label="Latency p95" value={formatMs(totals.p95LatencyMs)} />
      <StatTile hint="Answered by a later provider" label="Fallbacks" value={formatCount(totals.fallbacks)} />
    </StatGrid>
  );
}

function TrendCard({ report }: { report: AiStatsReport }) {
  const [metric, setMetric] = useState<AiMetric>("calls");
  const table = useMemo(() => seriesTable(report, metric), [report, metric]);
  return (
    <SectionCard
      action={
        <ToggleGroup aria-label="Chart measure" onValueChange={(value) => setMetric(value as AiMetric)} value={metric}>
          {(Object.keys(METRIC_LABELS) as AiMetric[]).map((key) => (
            <ToggleGroupItem key={key} value={key}>
              {METRIC_LABELS[key]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
      description={`${METRIC_LABELS[metric]} per ${report.bucket === "hour" ? "hour" : "day"}, by model. UTC.`}
      title={`${METRIC_LABELS[metric]} by model`}
    >
      <StackedBarChart
        ariaLabel={`${METRIC_LABELS[metric]} by model over time`}
        formatValue={(value) => formatMetric(value, metric)}
        keys={table.keys}
        rows={table.rows}
      />
    </SectionCard>
  );
}

function ModelsTable({ report, compact }: { report: AiStatsReport; compact: boolean }) {
  const rows = compact ? report.models.slice(0, 5) : report.models;
  return (
    <SectionCard
      description={compact && report.models.length > 5 ? `Top 5 of ${report.models.length} by calls.` : "Every model called in this range."}
      title="Models"
    >
      <ResourceTable
        aria-label="AI models"
        columns={[
          { id: "calls", header: "Calls", fit: true, numeric: true, cell: (row) => formatCount(row.calls) },
          {
            id: "fail",
            header: "Failed",
            fit: true,
            numeric: true,
            cell: (row) =>
              row.failed ? <span className="text-destructive">{formatShare(row.failed, row.calls)}</span> : <span className="text-faint">0</span>,
          },
          {
            id: "tokens",
            header: "Tokens in / out",
            fit: true,
            numeric: true,
            cell: (row) => `${formatCount(row.inputTokens)} / ${formatCount(row.outputTokens)}`,
          },
          { id: "cost", header: "Cost", fit: true, numeric: true, cell: (row) => formatUsd(row.costUsd) },
          {
            id: "latency",
            header: "p95",
            fit: true,
            numeric: true,
            showFrom: "3xl",
            cell: (row) => formatMs(row.p95LatencyMs),
          },
          {
            id: "avg",
            header: "Avg",
            fit: true,
            numeric: true,
            showFrom: "4xl",
            cell: (row) => formatMs(row.avgLatencyMs),
          },
          {
            id: "last",
            header: "Last call",
            fit: true,
            showFrom: "5xl",
            cell: (row) => <span className="text-dim">{ago(row.lastUsedAt)}</span>,
          },
        ]}
        empty={{ title: "No calls in this range" }}
        primary={{
          id: "model",
          header: "Model",
          cell: (row) => (
            <div className="grid min-w-0">
              <span className="truncate font-mono text-xs">{row.model}</span>
              <span className="truncate text-xs font-normal text-faint">{row.provider}</span>
            </div>
          ),
        }}
        rowKey={(row) => `${row.provider}/${row.model}`}
        rowLabel={(row) => row.model}
        rows={rows}
      />
    </SectionCard>
  );
}

function BreakdownCards({ report }: { report: AiStatsReport }) {
  return (
    <div className="grid gap-4 @4xl/ai:grid-cols-2">
      <SectionCard description="Calls per provider; failures and fallbacks below each." title="Providers">
        <BarList
          ariaLabel="Calls by provider"
          empty="No provider was called in this range."
          formatValue={formatCount}
          items={report.providers.map((provider) => ({
            key: provider.provider,
            label: provider.provider,
            value: provider.calls,
            detail: `${formatShare(provider.failed, provider.calls)} failed, ${formatCount(provider.fallbacks)} fallbacks, avg ${formatMs(provider.avgLatencyMs)}, ${formatUsd(provider.costUsd)}`,
          }))}
        />
      </SectionCard>
      <SectionCard description="The most frequent failure reasons." title="Errors">
        <BarList
          ariaLabel="Most frequent AI errors"
          empty="No failed calls in this range."
          formatValue={formatCount}
          items={report.errors.map((error) => ({
            key: `${error.provider}:${error.error}`,
            label: <span title={error.error}>{error.error}</span>,
            value: error.count,
            detail: `${error.provider}, last ${ago(error.lastAt)}`,
          }))}
        />
      </SectionCard>
    </div>
  );
}

/**
 * AI gateway statistics for the current tenant: headline numbers, a trend
 * by model, the models table and, unless `compact`, providers and errors.
 */
export function AiStatsPanel({
  client,
  cacheKey,
  compact = false,
  defaultDays = 7,
}: {
  client: ApiClient;
  cacheKey: string;
  compact?: boolean;
  defaultDays?: number;
}) {
  const [days, setDays] = useState(defaultDays);
  const query = useQuery({
    queryKey: ["usage", cacheKey, "ai", days],
    queryFn: () => client.aiStats(days),
    placeholderData: keepPreviousData,
  });
  const report = query.data;

  return (
    <div className="@container/ai grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid">
          <h2 className="text-sm font-medium text-paper">AI gateway</h2>
          <p className="text-xs text-faint">This tenant. Every provider attempt counts as a call.</p>
        </div>
        <ToggleGroup aria-label="Range" onValueChange={(value) => setDays(Number(value))} value={String(days)}>
          {AI_RANGES.map((range) => (
            <ToggleGroupItem key={range.days} value={String(range.days)}>
              {range.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{query.error instanceof Error ? query.error.message : "Could not load AI statistics."}</AlertDescription>
        </Alert>
      ) : null}
      {!report ? (
        query.isLoading ? (
          <div aria-busy="true" className="grid gap-2">
            <Skeleton className="h-20" />
            <Skeleton className="h-56" />
          </div>
        ) : null
      ) : report.totals.calls === 0 ? (
        <>
          <Tiles totals={report.totals} />
          <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-dim">
            No AI calls in this range. Calls through the gateway, the playground and workflow steps show up here.
          </p>
        </>
      ) : (
        <>
          <Tiles totals={report.totals} />
          <TrendCard report={report} />
          <ModelsTable compact={compact} report={report} />
          {compact ? null : <BreakdownCards report={report} />}
        </>
      )}
    </div>
  );
}

export default AiStatsPanel;
