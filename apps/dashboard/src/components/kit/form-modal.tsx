import type { FormEvent, ReactNode } from "react";
import { Modal } from "@rinci/ui/modal";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { modalBodyStyle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export interface FormModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  /** Text on the submit button, e.g. "Add account" or "Save changes". */
  submitLabel: string;
  /** Text while the request runs; defaults to "Saving...". */
  pendingLabel?: string;
  pending?: boolean;
  /** Disables submit, e.g. while required fields are empty. */
  canSubmit?: boolean;
  /** A readable error from the last attempt, shown above the buttons. */
  error?: string | null;
  destructive?: boolean;
  size?: "sm" | "default" | "lg" | "xl";
  onSubmit: () => void;
  children: ReactNode;
}

/**
 * Every add and edit form in the dashboard. A centred dialog on wide
 * screens, a bottom drawer on phones (Rinci UI's Modal picks), with the same
 * header, error line and Cancel / submit footer everywhere.
 */
export function FormModal({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  pendingLabel = "Saving...",
  pending = false,
  canSubmit = true,
  error,
  destructive = false,
  size = "default",
  onSubmit,
  children,
}: FormModalProps) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending && canSubmit) onSubmit();
  }

  return (
    <Modal onOpenChange={onOpenChange} open={open}>
      <Modal.Content className="bg-card" size={size}>
        <form className="flex min-h-0 flex-col" noValidate onSubmit={handleSubmit}>
          <Modal.Header>
            <Modal.Title className="text-base font-medium">{title}</Modal.Title>
            {description ? (
              <Modal.Description className="text-sm text-dim">{description}</Modal.Description>
            ) : null}
          </Modal.Header>
          <Modal.Body className="grid gap-4 py-1" style={modalBodyStyle}>
            {children}
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </Modal.Body>
          <Modal.Footer className="flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button onPress={() => onOpenChange(false)} type="button" variant="outline">
              Cancel
            </Button>
            <Button
              className={cn(destructive && "bg-destructive text-ink data-[hovered]:bg-destructive/90")}
              disabled={!canSubmit}
              loading={pending}
              type="submit"
              variant={destructive ? "destructive" : "default"}
            >
              {pending ? pendingLabel : submitLabel}
            </Button>
          </Modal.Footer>
        </form>
      </Modal.Content>
    </Modal>
  );
}
