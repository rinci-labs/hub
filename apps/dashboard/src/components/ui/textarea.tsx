import { Textarea as RinciTextarea, type TextareaProps } from "@rinci/ui/textarea";

import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: TextareaProps) {
  return (
    <RinciTextarea
      className={cn("rounded-lg bg-transparent shadow-none", className)}
      error={props["aria-invalid"] === true || props["aria-invalid"] === "true"}
      {...props}
    />
  );
}

export { Textarea };
