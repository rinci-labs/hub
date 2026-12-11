import type { ComponentProps } from "react";
import { Alert as AlmachAlert } from "@almach/ui/alert";

import { cn } from "@/lib/utils";

function Alert({ className, ...props }: ComponentProps<typeof AlmachAlert>) {
  return (
    <AlmachAlert
      className={cn(
        "items-start gap-2.5 bg-card p-3 text-sm [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

const AlertTitle = AlmachAlert.Title;

function AlertDescription({ className, ...props }: ComponentProps<typeof AlmachAlert.Description>) {
  return <AlmachAlert.Description className={cn("mt-0 min-w-0", className)} {...props} />;
}

export { Alert, AlertTitle, AlertDescription };
