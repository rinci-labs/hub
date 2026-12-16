import type { ComponentProps } from "react";
import { Tabs as RinciTabs } from "@rinci/ui/tabs";

import { cn } from "@/lib/utils";

/** Underlined tabs with the hub's spacing. Each panel renders only while selected. */
function Tabs(props: ComponentProps<typeof RinciTabs>) {
  return <RinciTabs {...props} />;
}

/** Full-width row with one hairline under it. */
function TabsList({ className, ...props }: ComponentProps<typeof RinciTabs.List>) {
  return <RinciTabs.List className={cn("min-w-full", className)} variant="underline" {...props} />;
}

/**
 * Three clear states: inactive faint, hovered dim, selected full ink with the
 * 2px underline. The kit's trigger hangs 1px below the list (-mb-px), which
 * makes its scroll area show a scrollbar; mb-0 keeps it inside.
 */
function TabsTrigger({ className, ...props }: ComponentProps<typeof RinciTabs.Trigger>) {
  return (
    <RinciTabs.Trigger
      className={cn(
        "mb-0 px-3 py-2 text-[13px] text-faint data-[hovered]:text-dim data-[selected]:border-paper data-[selected]:text-paper",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: ComponentProps<typeof RinciTabs.Content>) {
  return <RinciTabs.Content className={cn("pt-4 outline-none", className)} {...props} />;
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
