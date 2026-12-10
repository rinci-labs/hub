import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

import { FormModal } from "./form-modal";

export interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  /** Text on the confirming button, e.g. "Delete provider". */
  confirmLabel: string;
  /** Red confirm button, for deletes and revocations. Default true. */
  destructive?: boolean;
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/**
 * One confirmation modal for the whole app, in place of window.confirm():
 * `if (await confirm({ title, confirmLabel })) remove.mutate(id)`.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const [open, setOpen] = useState(false);
  const resolver = useRef<((value: boolean) => void) | null>(null);

  const settle = useCallback((value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setOpen(false);
  }, []);

  const confirm = useCallback<Confirm>((next) => {
    // A second request replaces a pending one, which counts as cancelled.
    resolver.current?.(false);
    setOptions(next);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {options ? (
        <FormModal
          description={options.description}
          destructive={options.destructive ?? true}
          onOpenChange={(next) => {
            if (!next) settle(false);
          }}
          onSubmit={() => settle(true)}
          open={open}
          size="sm"
          submitLabel={options.confirmLabel}
          title={options.title}
        >
          {null}
        </FormModal>
      ) : null}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm must be used inside <ConfirmProvider>");
  return confirm;
}
