import { Select as AlmachSelect } from "@almach/ui/select";

import { cn } from "@/lib/utils";

export interface SelectOption {
  value: string;
  label: string;
}

/**
 * A themed dropdown with a fixed list of options. It fills its container and
 * may shrink below Almach's 10rem minimum, so it never spills over the field
 * next to it in a narrow grid column.
 */
function Select({
  value,
  onValueChange,
  options,
  disabled,
  placeholder,
  className,
  ...props
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  title?: string;
  "aria-label"?: string;
}) {
  return (
    <AlmachSelect isDisabled={disabled ?? false} onValueChange={onValueChange} value={value}>
      <AlmachSelect.Trigger
        className={cn("h-9 w-full min-w-0 rounded-lg bg-transparent shadow-none", className)}
        {...props}
      >
        <AlmachSelect.Value {...(placeholder ? { placeholder } : {})} />
      </AlmachSelect.Trigger>
      <AlmachSelect.Content>
        {options.map((option) => (
          <AlmachSelect.Item key={option.value} value={option.value}>
            {option.label}
          </AlmachSelect.Item>
        ))}
      </AlmachSelect.Content>
    </AlmachSelect>
  );
}

export { Select };
