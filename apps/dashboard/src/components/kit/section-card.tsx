import type { ReactNode } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * A titled block of a page: title and one-line description on the left, the
 * section's main action (usually "Add ...") on the right, content below.
 * On phones the action drops under the title.
 */
export function SectionCard({
  title,
  description,
  action,
  children,
  className,
  contentClassName,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <Card className={cn("shadow-none", className)}>
      <CardHeader className="gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="grid min-w-0 gap-1">
          <CardTitle>{title}</CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </div>
        {action ? <div className="flex flex-wrap items-center gap-2 sm:justify-end">{action}</div> : null}
      </CardHeader>
      {children ? <CardContent className={cn("grid gap-4", contentClassName)}>{children}</CardContent> : null}
    </Card>
  );
}
