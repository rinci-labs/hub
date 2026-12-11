import type { ReactNode } from "react";
import { ToggleGroup as AlmachToggleGroup } from "@almach/ui/toggle";

import { cn } from "@/lib/utils";

/** A single-choice segmented control: exactly one option is always selected. */
function ToggleGroup({
  value,
  onValueChange,
  className,
  children,
  ...props
}: {
  value: string;
  onValueChange: (value: string) => void;
  className?: string;
  children: ReactNode;
  "aria-label"?: string;
}) {
  return (
    <AlmachToggleGroup
      className={cn("h-9 w-fit gap-0.5 rounded-lg p-1", className)}
      disallowEmptySelection
      onSelectionChange={(keys) => {
        const [key] = [...keys];
        if (key !== undefined) onValueChange(String(key));
      }}
      selectedKeys={new Set([value])}
      selectionMode="single"
      variant="soft"
      {...props}
    >
      {children}
    </AlmachToggleGroup>
  );
}

function ToggleGroupItem({
  value,
  disabled,
  children,
}: {
  value: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <AlmachToggleGroup.Item
      className="h-7 rounded-md px-2.5 text-xs"
      id={value}
      isDisabled={disabled ?? false}
    >
      {children}
    </AlmachToggleGroup.Item>
  );
}

export { ToggleGroup, ToggleGroupItem };
