import { describe, expect, it } from "bun:test";
import { render, screen } from "@testing-library/react";

import { Button } from "@/components/ui/button";

describe("test setup", () => {
  it("renders an Rinci UI component into the DOM", () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("loads Markdown through ?raw like Vite", async () => {
    const md = (await import("../../../docs/services.md?raw")).default;
    expect(md).toContain("# Service gateway");
  });
});
