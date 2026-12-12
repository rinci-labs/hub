import { Badge as RinciBadge, badgeVariants, type BadgeProps } from "@rinci/ui/badge";

import { cn } from "@/lib/utils";

/** Small pill labels for statuses and roles. */
function Badge({ className, ...props }: BadgeProps) {
  return (
    <RinciBadge
      className={cn(
        "h-5 w-fit shrink-0 rounded-4xl px-2 text-[10px] tracking-wide whitespace-nowrap uppercase",
        className,
      )}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
