import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** An icon button that copies `value` and shows a check for a moment. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={label}
      onPress={() => {
        void navigator.clipboard
          ?.writeText(value)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          })
          // Clipboard blocked: the value stays selectable on screen.
          .catch(() => undefined);
      }}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

/**
 * A monospace block with a copy button. The button has its own column, so
 * long lines scroll under nothing and the button never covers the text.
 */
export function CodeBlock({ value, label, className }: { value: string; label: string; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-start rounded-lg border bg-muted/30", className)}>
      <pre className="min-w-0 flex-1 overflow-x-auto py-3 pl-3 font-mono text-xs leading-relaxed whitespace-pre">
        {value}
      </pre>
      <div className="shrink-0 p-1.5">
        <CopyButton label={label} value={value} />
      </div>
    </div>
  );
}
