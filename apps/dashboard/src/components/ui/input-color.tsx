import type { ComponentProps } from "react";
import { InputColor as RinciInputColor } from "@rinci/ui/input-color";

import { cn } from "@/lib/utils";

/** Rinci UI's colour field: a swatch that opens a picker, plus the typed value. */
function InputColor({ className, ...props }: ComponentProps<typeof RinciInputColor>) {
  return <RinciInputColor className={cn("rounded-lg", className)} {...props} />;
}

export { InputColor };
