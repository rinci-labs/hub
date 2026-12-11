import { Select as RinciSelect } from "@rinci/ui/select";

import { cn } from "@/lib/utils";

export interface SelectOption {
  value: string;
  label: string;
}

/**
 * A themed dropdown with a fixed list of options. It fills its container and
 * may shrink below the library's 10rem minimum, so it never spills over the field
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
    <RinciSelect isDisabled={disabled ?? false} onValueChange={onValueChange} value={value}>
      <RinciSelect.Trigger
        className={cn("h-9 w-full min-w-0 rounded-lg bg-transparent shadow-none", className)}
        {...props}
      >
        <RinciSelect.Value {...(placeholder ? { placeholder } : {})} />
      </RinciSelect.Trigger>
      <RinciSelect.Content>
        {options.map((option) => (
          <RinciSelect.Item key={option.value} value={option.value}>
            {option.label}
          </RinciSelect.Item>
        ))}
      </RinciSelect.Content>
    </RinciSelect>
  );
}

export { Select };
