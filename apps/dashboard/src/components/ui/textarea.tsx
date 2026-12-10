import { Textarea as AlmachTextarea, type TextareaProps } from "@almach/ui/textarea";

import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: TextareaProps) {
  return (
    <AlmachTextarea
      className={cn("rounded-lg bg-transparent shadow-none", className)}
      error={props["aria-invalid"] === true || props["aria-invalid"] === "true"}
      {...props}
    />
  );
}

export { Textarea };
