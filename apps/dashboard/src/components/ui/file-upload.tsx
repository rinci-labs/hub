import type { ComponentProps } from "react";
import { FileUpload as RinciFileUpload } from "@rinci/ui/file-upload";

import { cn } from "@/lib/utils";

/** Rinci UI's drop zone with a Browse button. */
function FileUpload({ className, ...props }: ComponentProps<typeof RinciFileUpload>) {
  return <RinciFileUpload className={cn("rounded-lg", className)} {...props} />;
}

export { FileUpload };
