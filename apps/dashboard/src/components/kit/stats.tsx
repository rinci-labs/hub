import type { ReactNode } from "react";
import { Meter } from "@rinci/ui/meter";

import { Card } from "@/components/ui/card";

import { cn } from "@/lib/utils";

/** One headline number: label, value, and a short line of context. */
export function StatTile({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** "bad" marks a value that needs attention; the hint should say why. */
  tone?: "default" | "bad";
}) {
  return (
    <Card className="grid min-w-0 content-start gap-1 px-3.5 py-3 shadow-none" data-testid="stat-tile">
      <span className="truncate text-xs text-dim">{label}</span>
      <span
        className={cn(
          "truncate text-xl font-medium tracking-tight tabular-nums",
          tone === "bad" ? "text-destructive" : "text-paper",
        )}
      >
        {value}
      </span>
      {hint ? <span className="truncate text-xs text-faint">{hint}</span> : null}
    </Card>
  );
}

/** A row of stat tiles that wraps to fit its container. */
export function StatGrid({ children }: { children: ReactNode }) {
  return (
    <div className="@container/stats">
      <div className="grid grid-cols-2 gap-2 @xl/stats:grid-cols-3 @4xl/stats:grid-cols-6">{children}</div>
    </div>
  );
}

/**
 * A ranked list with a bar per row, for a handful of categories (providers,
 * error reasons). Bars are in one neutral colour: the order and the number
 * carry the meaning.
 */
export function BarList({
  items,
  formatValue = (value) => String(value),
  empty = "Nothing yet.",
  ariaLabel,
}: {
  items: Array<{ key: string; label: ReactNode; value: number; detail?: ReactNode }>;
  formatValue?: (value: number) => string;
  empty?: string;
  ariaLabel: string;
}) {
  const max = Math.max(1, ...items.map((item) => item.value));
  if (items.length === 0) return <p className="text-sm text-faint">{empty}</p>;
  return (
    <ul aria-label={ariaLabel} className="grid gap-2.5">
      {items.map((item) => (
        <li className="grid gap-1" key={item.key}>
          <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-paper">{item.label}</span>
            <span className="shrink-0 tabular-nums text-dim">{formatValue(item.value)}</span>
          </div>
          <Meter aria-label={typeof item.label === "string" ? item.label : item.key} maxValue={max} size="sm" value={item.value} />
          {item.detail ? <div className="truncate text-xs text-faint">{item.detail}</div> : null}
        </li>
      ))}
    </ul>
  );
}
