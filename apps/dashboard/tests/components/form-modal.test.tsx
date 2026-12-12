import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { FormModal, type FormModalProps } from "@/components/kit/form-modal";

function renderModal(overrides: Partial<FormModalProps> = {}) {
  const onOpenChange = mock((_open: boolean) => {});
  const onSubmit = mock(() => {});
  const props: FormModalProps = {
    open: true,
    onOpenChange,
    onSubmit,
    title: "Add account",
    description: "Connect a mailbox.",
    submitLabel: "Add account",
    children: <input aria-label="Address" />,
    ...overrides,
  };
  const utils = render(<FormModal {...props} />);
  return { ...utils, onOpenChange: props.onOpenChange as typeof onOpenChange, onSubmit: props.onSubmit as typeof onSubmit };
}

describe("FormModal (desktop)", () => {
  it("renders nothing while closed", () => {
    renderModal({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Connect a mailbox.")).toBeNull();
  });

  it("shows the title, description and children when open", () => {
    renderModal();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Add account" })).toBeTruthy();
    expect(within(dialog).getByText("Connect a mailbox.")).toBeTruthy();
    expect(within(dialog).getByRole("textbox", { name: "Address" })).toBeTruthy();
    // The dialog is labelled by its title.
    expect(screen.getByRole("dialog", { name: "Add account" })).toBe(dialog);
  });

  it("reserves room for the scrollbar in the body, so a height change cannot make it flicker", () => {
    renderModal();
    const body = document.querySelector<HTMLElement>("[data-slot=modal-body], [data-slot=drawer-body]");
    expect(body).not.toBeNull();
    expect(body?.style.scrollbarGutter).toBe("stable");
  });

  it("calls onSubmit once when Enter is pressed in a field", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderModal();
    await user.type(screen.getByRole("textbox", { name: "Address" }), "a@b.c{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("calls onSubmit once when the submit button is clicked", async () => {
    const user = userEvent.setup();
    const { onSubmit, onOpenChange } = renderModal();
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("disables submit and ignores Enter when canSubmit is false", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderModal({ canSubmit: false });
    const submit = screen.getByRole("button", { name: "Add account" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    await user.click(submit);
    await user.type(screen.getByRole("textbox", { name: "Address" }), "x{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows the pending label, disables submit and blocks a second submit while pending", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderModal({ pending: true, pendingLabel: "Adding..." });
    expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();
    const submit = screen.getByRole("button", { name: "Adding..." });
    expect(submit.hasAttribute("disabled")).toBe(true);
    await user.click(submit);
    await user.type(screen.getByRole("textbox", { name: "Address" }), "x{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("defaults the pending label to Saving...", () => {
    renderModal({ pending: true });
    expect(screen.getByRole("button", { name: "Saving..." })).toBeTruthy();
  });

  it("does not submit twice when pending flips on after the first submit", async () => {
    const user = userEvent.setup();
    const onSubmit = mock(() => {});
    function Harness() {
      const [pending, setPending] = useState(false);
      return (
        <FormModal
          onOpenChange={() => {}}
          onSubmit={() => {
            onSubmit();
            setPending(true);
          }}
          open
          pending={pending}
          submitLabel="Save"
          title="Edit"
        >
          <input aria-label="Name" />
        </FormModal>
      );
    }
    render(<Harness />);
    const field = screen.getByRole("textbox", { name: "Name" });
    await user.type(field, "{Enter}");
    await user.type(field, "{Enter}");
    await user.click(screen.getByRole("button", { name: "Saving..." }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows an error as an alert", () => {
    renderModal({ error: "That address is taken." });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("That address is taken.");
  });

  it("shows no alert without an error", () => {
    renderModal({ error: null });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("calls onOpenChange(false) from Cancel without submitting", async () => {
    const user = userEvent.setup();
    const { onOpenChange, onSubmit } = renderModal();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("calls onOpenChange(false) on Escape", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderModal();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("calls onOpenChange(false) from the header close button", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderModal();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("styles the submit button as destructive when asked", () => {
    const { unmount } = renderModal({ destructive: true, submitLabel: "Delete" });
    const destructive = screen.getByRole("button", { name: "Delete" });
    expect(destructive.className).toContain("bg-destructive");
    expect(destructive.className).toContain("text-ink");
    unmount();

    renderModal({ submitLabel: "Save" });
    const normal = screen.getByRole("button", { name: "Save" });
    expect(normal.className).not.toContain("bg-destructive");
  });
});

describe("FormModal (phone width)", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes("max-width"),
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: originalMatchMedia });
  });

  it("renders as Rinci UI's bottom drawer", () => {
    renderModal();
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-slot")).toBe("drawer-dialog");
    expect(dialog.getAttribute("data-placement")).toBe("bottom");
    expect(within(dialog).getByRole("heading", { name: "Add account" })).toBeTruthy();
    expect(within(dialog).getByText("Connect a mailbox.")).toBeTruthy();
  });

  it("still submits from the drawer", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderModal();
    await user.type(screen.getByRole("textbox", { name: "Address" }), "a@b.c{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Add account" }));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("closes from Cancel and Escape in the drawer", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderModal();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    onOpenChange.mockClear();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});
