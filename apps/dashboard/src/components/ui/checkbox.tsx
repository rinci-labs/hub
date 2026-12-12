import { Checkbox as RinciCheckbox } from "@rinci/ui/checkbox";

function Checkbox({
  checked,
  onCheckedChange,
  disabled,
  ...props
}: {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <RinciCheckbox
      // An empty box needs a visible edge on the dark surface.
      className="[&>div]:border-faint"
      isDisabled={disabled ?? false}
      isSelected={checked ?? false}
      {...(onCheckedChange ? { onChange: onCheckedChange } : {})}
      {...props}
    />
  );
}

export { Checkbox };
