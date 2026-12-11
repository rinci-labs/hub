import { Checkbox as AlmachCheckbox } from "@almach/ui/checkbox";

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
    <AlmachCheckbox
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
