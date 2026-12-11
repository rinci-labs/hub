import { Switch as AlmachSwitch } from "@almach/ui/switch";

/** An on/off control for settings that apply at once or on save. */
function Switch({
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
  "aria-describedby"?: string;
}) {
  return (
    <AlmachSwitch
      // The off track needs a visible edge on the dark surface.
      className="shrink-0 [&>div]:border-line"
      isDisabled={disabled ?? false}
      isSelected={checked ?? false}
      size="sm"
      {...(onCheckedChange ? { onChange: onCheckedChange } : {})}
      {...props}
    />
  );
}

export { Switch };
