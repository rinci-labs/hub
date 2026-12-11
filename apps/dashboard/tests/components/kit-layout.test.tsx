import { describe, expect, it } from "bun:test";
import { render, screen } from "@testing-library/react";

import { FormField, FormRow } from "@/components/kit/form-field";
import { SectionCard } from "@/components/kit/section-card";

describe("FormField", () => {
  it("labels its control", () => {
    render(
      <FormField htmlFor="name" label="Name">
        <input id="name" />
      </FormField>,
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toBeTruthy();
  });

  it("marks required fields with a hidden asterisk that is not part of the name", () => {
    render(
      <FormField htmlFor="email" label="Email" required>
        <input id="email" />
      </FormField>,
    );
    const star = screen.getByText("*");
    expect(star.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Email" })).toBeTruthy();
  });

  it("shows no asterisk when not required", () => {
    render(
      <FormField htmlFor="email" label="Email">
        <input id="email" />
      </FormField>,
    );
    expect(screen.queryByText("*")).toBeNull();
  });

  it("shows the hint when there is no error", () => {
    render(
      <FormField hint="We never share it." htmlFor="email" label="Email">
        <input id="email" />
      </FormField>,
    );
    expect(screen.getByText("We never share it.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("replaces the hint with an error alert", () => {
    render(
      <FormField error="Enter a valid address." hint="We never share it." htmlFor="email" label="Email">
        <input id="email" />
      </FormField>,
    );
    expect(screen.getByRole("alert").textContent).toBe("Enter a valid address.");
    expect(screen.queryByText("We never share it.")).toBeNull();
  });

  it("treats a null error as no error", () => {
    render(
      <FormField error={null} hint="Hint text" label="Email">
        <input />
      </FormField>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Hint text")).toBeTruthy();
  });
});

describe("FormRow", () => {
  it("renders its fields side by side in one grid", () => {
    const { container } = render(
      <FormRow>
        <FormField htmlFor="a" label="First">
          <input id="a" />
        </FormField>
        <FormField htmlFor="b" label="Last">
          <input id="b" />
        </FormField>
      </FormRow>,
    );
    const row = container.firstElementChild!;
    expect(row.children).toHaveLength(2);
    expect(row.className).toContain("sm:grid-cols-2");
    expect(screen.getByRole("textbox", { name: "First" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Last" })).toBeTruthy();
  });
});

describe("SectionCard", () => {
  it("shows the title, description, action and content", () => {
    render(
      <SectionCard action={<button type="button">Add domain</button>} description="Where mail is received." title="Domains">
        <p>content</p>
      </SectionCard>,
    );
    expect(screen.getByRole("heading", { name: "Domains" })).toBeTruthy();
    expect(screen.getByText("Where mail is received.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add domain" })).toBeTruthy();
    expect(screen.getByText("content")).toBeTruthy();
  });

  it("leaves out the description, action and content when not given", () => {
    const { container } = render(<SectionCard title="Empty" />);
    expect(screen.getByRole("heading", { name: "Empty" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    // Only the header is rendered inside the card.
    expect(container.firstElementChild!.children).toHaveLength(1);
  });
});
