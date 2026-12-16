import type { ReactNode } from "react";
import { DropdownMenu } from "@rinci/ui/dropdown-menu";
import { Empty } from "@rinci/ui/empty";
import { Table } from "@rinci/ui/table";
import { MoreHorizontalIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Container widths (of the table itself) a column can wait for. */
export type ColumnBreakpoint = "3xl" | "4xl" | "5xl" | "6xl";

// Tailwind only generates classes it can see written out in full.
const showFromClass: Record<ColumnBreakpoint, string> = {
  "3xl": "hidden @3xl/rt:table-cell",
  "4xl": "hidden @4xl/rt:table-cell",
  "5xl": "hidden @5xl/rt:table-cell",
  "6xl": "hidden @6xl/rt:table-cell",
};

export interface ResourceColumn<T> {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Width on the table layout, e.g. "w-[140px]" or "w-[30%]". */
  className?: string;
  align?: "start" | "end";
  /** Leave the column out of the narrow card layout (shown only as a table). */
  hideOnCard?: boolean;
  /** True when this row has no value for the column: the card then leaves
   *  the field out instead of showing a label with nothing under it. */
  isEmpty?: (row: T) => boolean;
  /**
   * Shrink the column to its content and never wrap it. For status badges,
   * dates, numbers and other short values. Columns without it share the
   * width that is left, and long text in them is cut with an ellipsis.
   */
  fit?: boolean;
  /**
   * Show the column in the table only once the table is at least this wide.
   * Narrower tables leave it out. The card layout still shows it unless
   * `hideOnCard` is set.
   */
  showFrom?: ColumnBreakpoint;
  /** A number: tabular figures, aligned to the end unless `align` says otherwise. */
  numeric?: boolean;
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
  /**
   * A control shown on the row itself, before the "..." menu, such as a
   * Resend button on a failed email. Return null for rows without one.
   */
  rowAction?: (row: T) => ReactNode;
  empty?: { title: string; description?: ReactNode; action?: ReactNode };
  loading?: boolean;
  onRowClick?: (row: T) => void;
  /** Readable name of a row for the actions menu's label, e.g. the domain. */
  rowLabel?: (row: T) => string;
  "aria-label": string;
}

/** The "..." menu of a row, or of anything else with a few actions. */
export function ActionsMenu({ label, actions }: { label: string; actions: RowAction[] }) {
  return <RowMenu actions={actions} label={label} />;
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

function isEnd<T>(column: ResourceColumn<T>) {
  return (column.align ?? (column.numeric ? "end" : "start")) === "end";
}

/** Classes shared by a column's header and its cells. */
function columnClass<T>(column: ResourceColumn<T>) {
  return cn(
    isEnd(column) ? "text-right" : "text-left",
    column.fit && "w-px whitespace-nowrap",
    column.numeric && "tabular-nums",
    column.showFrom && showFromClass[column.showFrom],
    column.className,
  );
}

/**
 * The dashboard's list of things: a table when there is room, stacked cards
 * when there is not. The switch follows the width of the list itself (a
 * container query), so it holds whether the sidebar is open or not. Row
 * actions sit in one "..." menu at the end of each row.
 *
 * The table sizes its columns to their content: `fit` columns take what they
 * need, the others share the rest, so the title column gets the room.
 */
export function ResourceTable<T>({
  rows,
  rowKey,
  primary,
  columns,
  actions,
  rowAction,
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

  const hasActions = Boolean(actions || rowAction);
  const tableColumns = [primary, ...columns];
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

  const rowControls = (row: T) => {
    const inline = rowAction?.(row) ?? null;
    const menu = actions ? <RowMenu actions={actions(row)} label={labelFor(row)} /> : null;
    if (!inline && !menu) return null;
    return (
      <div className="flex items-center justify-end gap-1">
        {inline}
        {menu}
      </div>
    );
  };

  return (
    <div className="@container/rt min-w-0">
      {/* Table layout */}
      <div className="hidden @2xl/rt:block">
        <Table aria-label={ariaLabel} className="table-auto">
          <Table.Header>
            <Table.Row className="hover:bg-transparent">
              {tableColumns.map((column) => (
                <Table.Head className={cn("text-dim", columnClass(column))} key={column.id} scope="col">
                  {column.header}
                </Table.Head>
              ))}
              {hasActions ? (
                <Table.Head className="w-px px-2" scope="col">
                  <span className="sr-only">Actions</span>
                </Table.Head>
              ) : null}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => {
              const click = clickProps(row);
              return (
                <Table.Row
                  className={cn("last:border-0 hover:bg-muted/20", click.className)}
                  key={rowKey(row)}
                  onClick={click.onClick}
                  onKeyDown={click.onKeyDown}
                  tabIndex={click.tabIndex}
                >
                  {tableColumns.map((column, index) => (
                    <Table.Cell className={cn(index === 0 && "font-medium", columnClass(column))} key={column.id}>
                      {column.fit ? (
                        column.cell(row)
                      ) : (
                        // A one-track grid that may shrink to nothing: the
                        // cell adds no minimum width to its column, so the
                        // table never overflows and long text gets an
                        // ellipsis instead.
                        <div className="grid grid-cols-[minmax(0,1fr)]">
                          <div className="min-w-0 truncate">{column.cell(row)}</div>
                        </div>
                      )}
                    </Table.Cell>
                  ))}
                  {hasActions ? <Table.Cell className="w-px px-2 py-2 whitespace-nowrap">{rowControls(row)}</Table.Cell> : null}
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>
      </div>

      {/* Card layout */}
      <ul aria-label={ariaLabel} className="grid gap-2 @2xl/rt:hidden">
        {rows.map((row) => {
          const click = clickProps(row);
          const cardColumns = columns.filter((column) => !column.hideOnCard && !column.isEmpty?.(row));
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
                {hasActions ? rowControls(row) : null}
              </div>
              {cardColumns.length > 0 ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  {cardColumns.map((column) => (
                    <div className="min-w-0" key={column.id}>
                      <dt className="text-xs text-faint">{column.header}</dt>
                      <dd className={cn("mt-0.5 min-w-0 break-words", column.numeric && "tabular-nums")}>
                        {column.cell(row)}
                      </dd>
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
