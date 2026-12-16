import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import type { ApiClient, UsageReport } from "@/api";
import { ResourceTable, SectionCard, StatGrid, StatTile } from "@/components/kit";
import { StackedBarChart } from "@/components/kit/charts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatCount, formatUsd } from "@/lib/ai-stats";

type Kind = UsageReport["rows"][number]["kind"];

/** Fixed order: a channel keeps its colour whichever channels have data. */
export const KIND_LABELS: Record<Kind, string> = {
  email: "Emails",
  ai: "AI calls",
  task: "Tasks",
  workflow: "Workflow runs",
  service: "Service calls",
};
const KINDS = Object.keys(KIND_LABELS) as Kind[];

const RANGES = [7, 30, 90] as const;
const dayLabel = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

/** One row per day of the range (UTC), one key per channel label, zero where nothing ran. */
export function dailyByKind(report: UsageReport, now = new Date()): Array<Record<string, string | number>> {
  const rows = new Map<string, Record<string, string | number>>();
  for (let back = report.days - 1; back >= 0; back -= 1) {
    const day = new Date(now.getTime() - back * 24 * 3600_000).toISOString().slice(0, 10);
    const row: Record<string, string | number> = { day, label: dayLabel.format(new Date(`${day}T00:00:00Z`)) };
    for (const kind of KINDS) row[KIND_LABELS[kind]] = 0;
    rows.set(day, row);
  }
  for (const point of report.daily) {
    const row = rows.get(point.day);
    const label = KIND_LABELS[point.kind as Kind];
    if (row && label) row[label] = Number(row[label] ?? 0) + point.units;
  }
  return [...rows.values()];
}

/** Metered work of every channel for the tenant: totals, a daily chart, and each provider and model. */
export function ChannelUsagePanel({ client, cacheKey }: { client: ApiClient; cacheKey: string }) {
  const [days, setDays] = useState(30);
  const query = useQuery({
    queryKey: ["usage", cacheKey, "channels", days],
    queryFn: () => client.usageReport(days),
    placeholderData: keepPreviousData,
  });
  const report = query.data;
  const rows = useMemo(() => (report ? dailyByKind(report) : []), [report]);
  const totals = useMemo(() => {
    const byKind = new Map<Kind, number>();
    for (const row of report?.rows ?? []) byKind.set(row.kind, (byKind.get(row.kind) ?? 0) + row.units);
    return byKind;
  }, [report]);
  const cost = (report?.rows ?? []).reduce((sum, row) => sum + row.costUsd, 0);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid">
          <h2 className="text-sm font-medium text-paper">Usage by channel</h2>
          <p className="text-xs text-faint">
            This tenant.{" "}
            {report
              ? report.aiTokens.limit > 0
                ? `AI tokens in the current 24h window: ${formatCount(report.aiTokens.used)} of ${formatCount(report.aiTokens.limit)}.`
                : `AI tokens in the current 24h window: ${formatCount(report.aiTokens.used)} (no cap).`
              : null}
          </p>
        </div>
        <ToggleGroup aria-label="Usage range" onValueChange={(value) => setDays(Number(value))} value={String(days)}>
          {RANGES.map((range) => (
            <ToggleGroupItem key={range} value={String(range)}>
              {range}d
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {query.error ? (
        <Alert variant="destructive">
          <AlertDescription>{query.error instanceof Error ? query.error.message : "Could not load usage."}</AlertDescription>
        </Alert>
      ) : null}
      {!report ? (
        query.isLoading ? <Skeleton className="h-56" /> : null
      ) : (
        <>
          <StatGrid>
            {KINDS.map((kind) => (
              <StatTile key={kind} label={KIND_LABELS[kind]} value={formatCount(totals.get(kind) ?? 0)} />
            ))}
            <StatTile hint="Priced AI models" label="AI cost" value={formatUsd(cost)} />
          </StatGrid>
          <SectionCard description="Units per day, by channel. UTC." title="Daily usage">
            <StackedBarChart
              ariaLabel="Daily usage by channel"
              formatValue={formatCount}
              keys={KINDS.map((kind) => KIND_LABELS[kind])}
              rows={rows}
            />
          </SectionCard>
          <SectionCard description="Every provider and model that did work in this range." title="By provider">
            <ResourceTable
              aria-label="Usage by provider"
              columns={[
                { id: "provider", header: "Provider", cell: (row) => row.provider ?? <span className="text-faint">None</span> },
                {
                  id: "model",
                  header: "Model or account",
                  showFrom: "3xl",
                  cell: (row) => (row.model ? <span className="font-mono text-xs">{row.model}</span> : <span className="text-faint">None</span>),
                },
                { id: "units", header: "Units", fit: true, numeric: true, cell: (row) => formatCount(row.units) },
                {
                  id: "failures",
                  header: "Failed",
                  fit: true,
                  numeric: true,
                  cell: (row) => (row.failures ? <span className="text-destructive">{formatCount(row.failures)}</span> : <span className="text-faint">0</span>),
                },
                {
                  id: "tokens",
                  header: "Tokens",
                  fit: true,
                  numeric: true,
                  cell: (row) => formatCount(row.inputTokens + row.outputTokens),
                },
                { id: "cost", header: "Cost", fit: true, numeric: true, cell: (row) => formatUsd(row.costUsd) },
              ]}
              empty={{ title: "No usage recorded in this range" }}
              primary={{ id: "kind", header: "Channel", cell: (row) => KIND_LABELS[row.kind] }}
              rowKey={(row) => `${row.kind}-${row.provider}-${row.model}`}
              rows={report.rows}
            />
          </SectionCard>
        </>
      )}
    </div>
  );
}

export default ChannelUsagePanel;
