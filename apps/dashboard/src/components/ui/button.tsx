import { Button as AlmachButton, buttonVariants, type ButtonProps } from "@almach/ui/button";

import { cn } from "@/lib/utils";

/** Almach's button in the hub's shape: soft corners, no drop shadow, and the
 *  accent colour on hover for the primary action. */
function Button({ className, variant, ...props }: ButtonProps) {
  return (
    <AlmachButton
      className={cn(
        "rounded-lg shadow-none",
        (variant ?? "default") === "default" && "data-[hovered]:bg-signal",
        variant === "outline" && "bg-transparent",
        variant === "destructive" &&
          "bg-destructive/15 text-destructive data-[hovered]:bg-destructive/25",
        className,
      )}
      variant={variant}
      {...props}
    />
  );
}

export { Button, buttonVariants };
export type { ButtonProps };
