import type { ReactNode } from "react";
import { DropdownMenu } from "@almach/ui/dropdown-menu";
import { Empty } from "@almach/ui/empty";
import { MoreHorizontalIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ResourceColumn<T> {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Width on the table layout, e.g. "w-[140px]" or "w-[30%]". */
  className?: string;
  align?: "start" | "end";
  /** Leave the column out of the narrow card layout (shown only as a table). */
  hideOnCard?: boolean;
}

export interface RowAction {
  label: string;
  onSelect: () => void;
  icon?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
}

export interface ResourceTableProps<T> {
  rows: T[];
  rowKey: (row: T) => string;
  /** Title column: the first cell, and the card's heading on narrow screens. */
  primary: ResourceColumn<T>;
  columns: ResourceColumn<T>[];
  /** Per-row menu; omitted or empty means no menu column. */
  actions?: (row: T) => RowAction[];
  empty?: { title: string; description?: ReactNode; action?: ReactNode };
  loading?: boolean;
  onRowClick?: (row: T) => void;
  /** Readable name of a row for the actions menu's label, e.g. the domain. */
  rowLabel?: (row: T) => string;
  "aria-label": string;
}

function RowMenu({ label, actions }: { label: string; actions: RowAction[] }) {
  if (actions.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Button aria-label={`Actions for ${label}`} size="icon-sm" variant="ghost">
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" className="min-w-[10rem]">
        {actions.map((action) => (
          <DropdownMenu.Item
            destructive={action.destructive ?? false}
            disabled={action.disabled ?? false}
            key={action.label}
            onAction={action.onSelect}
            textValue={action.label}
          >
            {action.icon}
            {action.label}
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/**
 * The dashboard's list of things: a table when there is room, stacked cards
 * when there is not. The switch follows the width of the list itself (a
 * container query), so it holds whether the sidebar is open or not. Row
 * actions sit in one "..." menu at the end of each row.
 */
export function ResourceTable<T>({
  rows,
  rowKey,
  primary,
  columns,
  actions,
  empty,
  loading = false,
  onRowClick,
  rowLabel,
  "aria-label": ariaLabel,
}: ResourceTableProps<T>) {
  const labelFor = (row: T) => rowLabel?.(row) ?? "this row";
  if (loading) {
    return (
      <div aria-busy="true" className="grid gap-2">
        {[0, 1, 2].map((index) => (
          <div className="skeleton-shimmer h-12 rounded-lg" key={index} />
        ))}
      </div>
    );
  }

  if (rows.length === 0 && empty) {
    return (
      <Empty className="rounded-lg" size="sm" variant="dashed">
        <Empty.Title className="text-sm font-medium">{empty.title}</Empty.Title>
        {empty.description ? (
          <Empty.Description className="max-w-sm text-sm text-dim">{empty.description}</Empty.Description>
        ) : null}
        {empty.action ? <Empty.Actions>{empty.action}</Empty.Actions> : null}
      </Empty>
    );
  }

  const hasActions = Boolean(actions);
  const alignClass = (column: ResourceColumn<T>) => (column.align === "end" ? "text-right" : "text-left");
  const clickProps = (row: T) =>
    onRowClick
      ? {
          className: "cursor-pointer focus-visible:outline-2 focus-visible:outline-signal",
          tabIndex: 0,
          onClick: (event: React.MouseEvent) => {
            // Clicks on the row's own controls do not open it.
            if ((event.target as HTMLElement).closest("button, a, input, [role=menu]")) return;
            onRowClick(row);
          },
          // Keyboard users open a row with Enter or Space, like a button.
          onKeyDown: (event: React.KeyboardEvent) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onRowClick(row);
            }
          },
        }
      : {};

  return (
    <div className="@container/rt min-w-0">
      {/* Table layout */}
      <div className="hidden overflow-hidden rounded-lg border @2xl/rt:block">
        <table aria-label={ariaLabel} className="w-full table-fixed text-sm">
          <thead className="bg-muted/40">
            <tr className="border-b">
              {[primary, ...columns].map((column) => (
                <th
                  className={cn("h-10 px-3 font-medium text-dim", alignClass(column), column.className)}
                  key={column.id}
                  scope="col"
                >
                  {column.header}
                </th>
              ))}
              {hasActions ? (
                <th className="w-12 px-2" scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const click = clickProps(row);
              return (
                <tr
                  className={cn("border-b transition-colors last:border-0 hover:bg-muted/30", click.className)}
                  key={rowKey(row)}
                  onClick={click.onClick}
                  onKeyDown={click.onKeyDown}
                  tabIndex={click.tabIndex}
                >
                  {[primary, ...columns].map((column, index) => (
                    <td
                      className={cn(
                        "min-w-0 px-3 py-3 align-middle",
                        index === 0 && "font-medium",
                        alignClass(column),
                        column.className,
                      )}
                      key={column.id}
                    >
                      <div className={cn("min-w-0 truncate", column.align === "end" && "flex justify-end")}>
                        {column.cell(row)}
                      </div>
                    </td>
                  ))}
                  {hasActions ? (
                    <td className="px-2 py-2 text-right">
                      <RowMenu actions={actions?.(row) ?? []} label={labelFor(row)} />
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Card layout */}
      <ul aria-label={ariaLabel} className="grid gap-2 @2xl/rt:hidden">
        {rows.map((row) => {
          const click = clickProps(row);
          const cardColumns = columns.filter((column) => !column.hideOnCard);
          return (
            <li
              className={cn("grid gap-3 rounded-lg border bg-background/40 p-3", click.className)}
              key={rowKey(row)}
              onClick={click.onClick}
              onKeyDown={click.onKeyDown}
              tabIndex={click.tabIndex}
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0 flex-1 text-sm font-medium break-words">{primary.cell(row)}</div>
                {hasActions ? <RowMenu actions={actions?.(row) ?? []} label={labelFor(row)} /> : null}
              </div>
              {cardColumns.length > 0 ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  {cardColumns.map((column) => (
                    <div className="min-w-0" key={column.id}>
                      <dt className="text-xs text-faint">{column.header}</dt>
                      <dd className="mt-0.5 min-w-0 break-words">{column.cell(row)}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
