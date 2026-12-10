import type { ComponentProps } from "react";
import { buttonVariants } from "@almach/ui/button";
import { Dialog as AlmachDialog } from "@almach/ui/dialog";

import { cn } from "@/lib/utils";

const Dialog = AlmachDialog;
const DialogHeader = AlmachDialog.Header;
const DialogDescription = AlmachDialog.Description;

function DialogContent({ className, ...props }: ComponentProps<typeof AlmachDialog.Content>) {
  return (
    <AlmachDialog.Content
      className={cn("rounded-xl bg-card md:rounded-xl", className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: ComponentProps<typeof AlmachDialog.Title>) {
  return (
    <AlmachDialog.Title
      className={cn("pr-8 text-base leading-snug font-medium tracking-normal", className)}
      {...props}
    />
  );
}

function DialogFooter({
  showCloseButton = false,
  children,
  ...props
}: ComponentProps<typeof AlmachDialog.Footer> & { showCloseButton?: boolean }) {
  return (
    <AlmachDialog.Footer {...props}>
      {children}
      {showCloseButton ? (
        <AlmachDialog.Close
          className={cn(
            buttonVariants({ variant: "outline" }),
            "rounded-lg bg-transparent shadow-none hover:bg-accent",
          )}
        >
          Close
        </AlmachDialog.Close>
      ) : null}
    </AlmachDialog.Footer>
  );
}

export { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle };
