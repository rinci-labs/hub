import type { ComponentProps } from "react";
import { Alert as RinciAlert } from "@rinci/ui/alert";

import { cn } from "@/lib/utils";

function Alert({ className, ...props }: ComponentProps<typeof RinciAlert>) {
  return (
    <RinciAlert
      className={cn(
        "items-start gap-2.5 bg-card p-3 text-sm [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

const AlertTitle = RinciAlert.Title;

function AlertDescription({ className, ...props }: ComponentProps<typeof RinciAlert.Description>) {
  return <RinciAlert.Description className={cn("mt-0 min-w-0", className)} {...props} />;
}

export { Alert, AlertTitle, AlertDescription };
