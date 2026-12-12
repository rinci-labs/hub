import type { ComponentProps, ReactNode } from "react";
import { Modal } from "@rinci/ui/modal";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Read-only views (an email's details, a log line). Built on Rinci UI's Modal:
 * a centred dialog on wide screens, a bottom drawer on phones. Put the
 * content in DialogBody so it scrolls and lines up with the header.
 * For forms use FormModal from components/kit.
 */
function Dialog({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Modal onOpenChange={onOpenChange} open={open}>
      {children}
    </Modal>
  );
}

function DialogContent({ className, ...props }: ComponentProps<typeof Modal.Content>) {
  return <Modal.Content className={cn("bg-card", className)} {...props} />;
}

const DialogHeader = Modal.Header;

function DialogTitle({ className, ...props }: ComponentProps<typeof Modal.Title>) {
  return <Modal.Title className={cn("pr-8 text-base leading-snug font-medium", className)} {...props} />;
}

function DialogDescription({ className, ...props }: ComponentProps<typeof Modal.Description>) {
  return <Modal.Description className={cn("text-sm text-dim", className)} {...props} />;
}

/**
 * Keeps room for the scrollbar in a modal body. Rinci UI animates the body's
 * height and hides overflow while it does; without a reserved gutter the
 * scrollbar coming and going changes the content width, text rewraps, the
 * height changes again and the body flickers and cannot be scrolled.
 */
export const modalBodyStyle = { scrollbarGutter: "stable" } as const;

function DialogBody({ className, style, ...props }: ComponentProps<typeof Modal.Body>) {
  return <Modal.Body className={cn("grid gap-4 py-1", className)} style={{ ...modalBodyStyle, ...style }} {...props} />;
}

function DialogFooter({
  showCloseButton = false,
  children,
  className,
}: {
  showCloseButton?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Modal.Footer className={cn("flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}>
      {children}
      {showCloseButton ? (
        <Modal.Close asChild>
          <Button variant="outline">Close</Button>
        </Modal.Close>
      ) : null}
    </Modal.Footer>
  );
}

export { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle };
