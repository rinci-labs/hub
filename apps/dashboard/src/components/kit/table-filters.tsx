import type { ReactNode } from "react";
import { DropdownMenu } from "@rinci/ui/dropdown-menu";
import { ListFilterIcon, SearchIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface TableFilter {
  /** Short name on the button and the menu, e.g. "Status". */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The first option is the unfiltered one ("All"); Reset goes back to it. */
  options: Array<{ value: string; label: string; disabled?: boolean }>;
}

/**
 * The filter row of every list, after the Rinci UI data table: a compact
 * search with its own clear button, one dashed button per filter that opens
 * a menu (it shows the chosen value once one is picked), Reset while anything
 * is filtered, and extra actions on the right. It wraps on narrow lists.
 */
export function TableFilters({
  search,
  filters = [],
  shown,
  total,
  actions,
}: {
  search?: { value: string; onChange: (value: string) => void; placeholder: string; label?: string };
  filters?: TableFilter[];
  /** Rows after filtering, and before: prints "12 of 40 rows". */
  shown?: number;
  total?: number;
  /** Extra controls at the end of the row, such as an export button. */
  actions?: ReactNode;
}) {
  const active = filters.filter((filter) => filter.value !== filter.options[0]?.value);
  const filtered = Boolean(search?.value) || active.length > 0;

  function reset() {
    search?.onChange("");
    for (const filter of active) {
      const first = filter.options[0]?.value;
      if (first !== undefined) filter.onChange(first);
    }
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-slot="table-filters">
      {search ? (
        <div className="relative w-full sm:w-64">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            aria-label={search.label ?? search.placeholder}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent pr-8 pl-8 text-sm outline-none placeholder:text-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            enterKeyHint="search"
            onChange={(event) => search.onChange(event.target.value)}
            placeholder={search.placeholder}
            spellCheck={false}
            type="search"
            value={search.value}
          />
          {search.value ? (
            <button
              aria-label="Clear search"
              className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
              onClick={() => search.onChange("")}
              type="button"
            >
              <XIcon aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
      {filters.map((filter) => {
        const chosen = filter.value !== filter.options[0]?.value ? filter.options.find((option) => option.value === filter.value) : undefined;
        return (
          <DropdownMenu key={filter.label}>
            <DropdownMenu.Trigger asChild>
              <Button
                aria-label={chosen ? `${filter.label}: ${chosen.label}` : filter.label}
                className={cn("h-8 gap-1.5 border-dashed px-2.5 text-[13px]", chosen && "border-solid")}
                size="sm"
                variant="outline"
              >
                <ListFilterIcon aria-hidden="true" className="size-3.5" />
                {filter.label}
                {chosen ? (
                  <span className="rounded-sm bg-secondary px-1.5 text-[11px] text-secondary-foreground">{chosen.label}</span>
                ) : null}
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content
              align="start"
              menuProps={{
                "aria-label": filter.label,
                selectionMode: "single",
                disallowEmptySelection: true,
                selectedKeys: new Set([filter.value]),
                onSelectionChange: (keys) => {
                  const [key] = keys === "all" ? [] : [...keys];
                  if (key !== undefined) filter.onChange(String(key));
                },
              }}
            >
              {filter.options.map((option) => (
                <DropdownMenu.Item disabled={option.disabled ?? false} id={option.value} key={option.value} textValue={option.label}>
                  {option.label}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu>
        );
      })}
      {filtered ? (
        <Button className="h-8" onPress={reset} size="sm" type="button" variant="ghost">
          Reset
        </Button>
      ) : null}
      {shown !== undefined || actions ? (
        <div className="ml-auto flex items-center gap-2">
          {shown !== undefined ? (
            <span aria-live="polite" className="text-xs whitespace-nowrap text-faint tabular-nums">
              {total !== undefined && total !== shown ? `${shown} of ${total} rows` : `${shown} rows`}
            </span>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
