import type { ReactNode } from "react";
import { Input as AlmachInput, type InputProps as AlmachInputProps } from "@almach/ui/input";

import { cn } from "@/lib/utils";

export interface InputProps extends AlmachInputProps {
  /**
   * Fixed text shown inside the field before the value, such as a path
   * prefix. It takes its own width (and truncates when long), so it never
   * sits on top of the typed text the way `leftElement` would.
   */
  startAdornment?: ReactNode;
}

function Input({ className, startAdornment, ...props }: InputProps) {
  const invalid = props["aria-invalid"] === true || props["aria-invalid"] === "true";
  if (startAdornment === undefined || startAdornment === null) {
    return (
      <AlmachInput
        className={cn("rounded-lg bg-transparent shadow-none", className)}
        error={invalid}
        {...props}
      />
    );
  }

  return (
    <div
      className={cn(
        "flex h-9 w-full min-w-0 items-center overflow-hidden [&>div]:h-full [&>div]:min-w-0 [&>div]:flex-1 rounded-lg border border-input bg-transparent transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40",
        invalid && "border-destructive",
        props.disabled && "opacity-50",
      )}
      data-slot="input-group"
    >
      <span
        className="flex h-full max-w-[45%] shrink-0 items-center truncate border-r border-input bg-muted/40 px-2.5 font-mono text-xs text-dim select-none"
      >
        <span className="truncate">{startAdornment}</span>
      </span>
      <AlmachInput
        className={cn(
          "h-full min-w-0 rounded-none border-0 bg-transparent shadow-none focus-visible:ring-0 focus-visible:outline-none",
          className,
        )}
        error={invalid}
        {...props}
      />
    </div>
  );
}

export { Input };
