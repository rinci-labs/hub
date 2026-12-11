import { Select as AlmachSelect } from "@almach/ui/select";
import { useCallback, useRef } from "react";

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
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useAboveListFix(triggerRef);
  return (
    <AlmachSelect isDisabled={disabled ?? false} onValueChange={onValueChange} value={value}>
      <AlmachSelect.Trigger
        ref={triggerRef}
        className={cn("h-9 w-full min-w-0 rounded-lg bg-transparent shadow-none", className)}
        {...props}
      >
        <AlmachSelect.Value {...(placeholder ? { placeholder } : {})} />
      </AlmachSelect.Trigger>
      <AlmachSelect.Content ref={contentRef}>
        {options.map((option) => (
          <AlmachSelect.Item key={option.value} value={option.value}>
            {option.label}
          </AlmachSelect.Item>
        ))}
      </AlmachSelect.Content>
    </AlmachSelect>
  );
}

/** Gap Almach leaves between the trigger and the list, in pixels. */
const LIST_OFFSET = 6;

/**
 * Almach's Select (3.13.0) places a list that opens above its trigger as if
 * the list were always its maximum height, so a short list floats with a gap
 * under it. This measures the list and shifts it down with margin-top, which
 * Almach never sets, so its own top/left updates on scroll keep working.
 */
function useAboveListFix(triggerRef: { current: HTMLButtonElement | null }) {
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback(
    (list: HTMLDivElement | null) => {
      cleanup.current?.();
      cleanup.current = null;
      if (!list) return;

      const align = () => {
        const trigger = triggerRef.current;
        if (!trigger) return;
        list.style.marginTop = "0px";
        const box = list.getBoundingClientRect();
        const anchor = trigger.getBoundingClientRect();
        const opensAbove = box.top < anchor.top;
        const gap = anchor.top - LIST_OFFSET - box.bottom;
        list.style.marginTop = opensAbove && gap > 0 ? `${gap}px` : "0px";
      };

      // Almach positions the list in an effect after mount; align after it.
      const frame = requestAnimationFrame(align);
      const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(align);
      resize?.observe(list);
      const onMove = () => requestAnimationFrame(align);
      window.addEventListener("scroll", onMove, true);
      window.addEventListener("resize", onMove);
      cleanup.current = () => {
        cancelAnimationFrame(frame);
        resize?.disconnect();
        window.removeEventListener("scroll", onMove, true);
        window.removeEventListener("resize", onMove);
      };
    },
    [triggerRef],
  );
}

export { Select };
