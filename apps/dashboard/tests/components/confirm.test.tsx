import { describe, expect, it } from "bun:test";
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ConfirmProvider, useConfirm, type ConfirmOptions } from "@/components/kit/confirm";

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

/** Renders the provider and hands back its confirm function. */
function setup() {
  let confirm: Confirm | null = null;
  function Grab() {
    confirm = useConfirm();
    return <p>page</p>;
  }
  render(
    <ConfirmProvider>
      <Grab />
    </ConfirmProvider>,
  );
  if (!confirm) throw new Error("confirm not captured");
  return confirm as Confirm;
}

/** Opens a confirm; the pending answer is wrapped so awaiting this does not wait for it. */
async function ask(confirm: Confirm, options: ConfirmOptions) {
  let answer!: Promise<boolean>;
  await act(async () => {
    answer = confirm(options);
  });
  return { answer };
}

describe("useConfirm", () => {
  it("throws outside ConfirmProvider", () => {
    const original = console.error;
    console.error = () => {};
    try {
      expect(() => renderHook(() => useConfirm())).toThrow("useConfirm must be used inside <ConfirmProvider>");
    } finally {
      console.error = original;
    }
  });

  it("renders no modal until asked", () => {
    setup();
    expect(screen.getByText("page")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the title, description and confirm label, and resolves true on confirm", async () => {
    const user = userEvent.setup();
    const confirm = setup();
    const { answer: result } = await ask(confirm, {
      title: "Delete provider?",
      description: "This cannot be undone.",
      confirmLabel: "Delete provider",
    });
    expect(screen.getByRole("dialog", { name: "Delete provider?" })).toBeTruthy();
    expect(screen.getByText("This cannot be undone.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Delete provider" }));
    expect(await result).toBe(true);
  });

  it("resolves false on Cancel", async () => {
    const user = userEvent.setup();
    const confirm = setup();
    const { answer: result } = await ask(confirm, { title: "Revoke key?", confirmLabel: "Revoke" });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await result).toBe(false);
  });

  it("resolves false on Escape", async () => {
    const user = userEvent.setup();
    const confirm = setup();
    const { answer: result } = await ask(confirm, { title: "Revoke key?", confirmLabel: "Revoke" });
    await user.keyboard("{Escape}");
    expect(await result).toBe(false);
  });

  it("cancels a pending request when a second one arrives", async () => {
    const user = userEvent.setup();
    const confirm = setup();
    const { answer: first } = await ask(confirm, { title: "First?", confirmLabel: "Do first" });
    const { answer: second } = await ask(confirm, { title: "Second?", confirmLabel: "Do second" });
    expect(await first).toBe(false);
    expect(screen.getByRole("dialog", { name: "Second?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Do first" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Do second" }));
    expect(await second).toBe(true);
  });

  it("is destructive by default and plain when destructive is false", async () => {
    const confirm = setup();
    await ask(confirm, { title: "Delete?", confirmLabel: "Delete" });
    expect(screen.getByRole("button", { name: "Delete" }).className).toContain("bg-destructive");

    await ask(confirm, { title: "Continue?", confirmLabel: "Continue", destructive: false });
    expect(screen.getByRole("button", { name: "Continue" }).className).not.toContain("bg-destructive");
  });
});
