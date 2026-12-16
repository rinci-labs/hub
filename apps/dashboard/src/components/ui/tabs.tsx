import type { ComponentProps } from "react";
import { Tabs as RinciTabs } from "@rinci/ui/tabs";

import { cn } from "@/lib/utils";

/** Underlined tabs with the hub's spacing. Each panel renders only while selected. */
function Tabs(props: ComponentProps<typeof RinciTabs>) {
  return <RinciTabs {...props} />;
}

function TabsList({ className, ...props }: ComponentProps<typeof RinciTabs.List>) {
  return <RinciTabs.List className={cn("overflow-x-auto", className)} variant="underline" {...props} />;
}

function TabsTrigger(props: ComponentProps<typeof RinciTabs.Trigger>) {
  return <RinciTabs.Trigger {...props} />;
}

function TabsContent({ className, ...props }: ComponentProps<typeof RinciTabs.Content>) {
  return <RinciTabs.Content className={cn("pt-4 outline-none", className)} {...props} />;
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
