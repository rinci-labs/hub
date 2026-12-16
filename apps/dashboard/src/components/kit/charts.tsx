import { Chart } from "@rinci/ui/chart";

/** Categorical series colours (styles.css), in fixed order. Index by the entity, never by rank. */
export const SERIES_COLORS = [1, 2, 3, 4, 5, 6, 7, 8].map((slot) => `var(--series-${slot})`);
export const OTHER_COLOR = "var(--series-other)";

export function seriesColor(index: number, key: string, otherKey = "Other"): string {
  return key === otherKey ? OTHER_COLOR : (SERIES_COLORS[index] ?? OTHER_COLOR);
}

/**
 * Stacked bars over time, one series per key, on one axis. A legend when there
 * are two or more series; the tooltip lists each series and the total.
 */
export function StackedBarChart({
  rows,
  keys,
  xKey = "label",
  height = 220,
  formatValue,
  ariaLabel,
}: {
  rows: Array<Record<string, string | number>>;
  keys: string[];
  xKey?: string;
  height?: number;
  formatValue: (value: number) => string;
  ariaLabel: string;
}) {
  return (
    <div aria-label={ariaLabel} role="img">
      <Chart.Container height={height}>
        <Chart.Bar data={rows} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
          <Chart.Grid />
          <Chart.XAxis dataKey={xKey} minTickGap={20} />
          <Chart.YAxis tickFormatter={(value: number) => formatValue(value)} width={52} />
          <Chart.Tooltip
            content={
              <Chart.TooltipContent
                formatter={(value, name) => [formatValue(Number(value)), String(name)]}
                showTotal={keys.length > 1}
              />
            }
            cursor="band"
          />
          {keys.length > 1 ? <Chart.Legend /> : null}
          {keys.map((key, index) => (
            <Chart.BarSeries
              dataKey={key}
              fill={seriesColor(index, key)}
              key={key}
              maxBarSize={32}
              name={key}
              // One bar, not a pile of tiles: only the top of the stack is rounded.
              radius={index === keys.length - 1 ? [4, 4, 0, 0] : 0}
              stackId="stack"
              stacked={keys.length > 1}
            />
          ))}
        </Chart.Bar>
      </Chart.Container>
    </div>
  );
}
