import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A label, its control and an optional hint or error, stacked. Used inside
 * FormModal so every form lines up the same way.
 */
export function FormField({
  label,
  htmlFor,
  hint,
  error,
  required = false,
  className,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", className)}>
      <label className="text-sm font-medium text-paper" htmlFor={htmlFor}>
        {label}
        {required ? (
          <span aria-hidden="true" className="ml-0.5 text-destructive">
            *
          </span>
        ) : null}
      </label>
      {children}
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-dim">{hint}</p>
      ) : null}
    </div>
  );
}

/** Two fields side by side on wide screens, stacked on phones. */
export function FormRow({ children }: { children: ReactNode }) {
  return <div className="grid items-start gap-4 sm:grid-cols-2">{children}</div>;
}

/**
 * A titled group of fields inside a long form, such as "Account" or
 * "Delivery". Groups after the first get a divider above them.
 */
export function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="grid min-w-0 gap-4 border-t border-line pt-4 first:border-t-0 first:pt-0"
    >
      <div className="grid gap-0.5">
        <h3 className="text-xs font-medium uppercase tracking-wide text-faint">{title}</h3>
        {description ? <p className="text-xs text-dim">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}
