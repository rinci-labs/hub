import { Input as AlmachInput, type InputProps } from "@almach/ui/input";

import { cn } from "@/lib/utils";

function Input({ className, ...props }: InputProps) {
  return (
    <AlmachInput
      className={cn("rounded-lg bg-transparent shadow-none", className)}
      error={props["aria-invalid"] === true || props["aria-invalid"] === "true"}
      {...props}
    />
  );
}

export { Input };
