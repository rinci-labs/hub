import { describe, expect, it, mock } from "bun:test";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

describe("Button", () => {
  it("maps variants onto the hub's classes", () => {
    render(
      <>
        <Button>Primary</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="destructive">Danger</Button>
        <Button variant="ghost">Ghost</Button>
      </>,
    );
    const primary = screen.getByRole("button", { name: "Primary" });
    expect(primary.className).toContain("rounded-lg");
    expect(primary.className).toContain("shadow-none");
    expect(primary.className).toContain("data-[hovered]:bg-signal");

    const outline = screen.getByRole("button", { name: "Outline" });
    expect(outline.className).toContain("bg-transparent");
    expect(outline.className).not.toContain("data-[hovered]:bg-signal");

    const danger = screen.getByRole("button", { name: "Danger" });
    expect(danger.className).toContain("bg-destructive/15");
    expect(danger.className).toContain("text-destructive");
    expect(danger.className).not.toContain("data-[hovered]:bg-signal");

    const ghost = screen.getByRole("button", { name: "Ghost" });
    expect(ghost.className).not.toContain("bg-transparent");
    expect(ghost.className).not.toContain("data-[hovered]:bg-signal");
  });

  it("lets a caller className win over the wrapper's", () => {
    render(<Button className="rounded-none">Square</Button>);
    const button = screen.getByRole("button", { name: "Square" });
    expect(button.className).toContain("rounded-none");
    expect(button.className).not.toContain("rounded-lg");
  });

  it("calls onPress and onClick", async () => {
    const user = userEvent.setup();
    const onPress = mock(() => {});
    const onClick = mock(() => {});
    render(
      <>
        <Button onPress={onPress}>Press</Button>
        <Button onClick={onClick}>Click</Button>
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Press" }));
    await user.click(screen.getByRole("button", { name: "Click" }));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not fire when disabled", async () => {
    const user = userEvent.setup();
    const onPress = mock(() => {});
    render(
      <Button disabled onPress={onPress}>
        Off
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Off" });
    expect(button.hasAttribute("disabled")).toBe(true);
    await user.click(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("renders a link when given href", () => {
    render(<Button href="/settings">Settings</Button>);
    const link = screen.getByRole("link", { name: "Settings" });
    expect(link.getAttribute("href")).toBe("/settings");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is disabled and shows a spinner while loading", async () => {
    const user = userEvent.setup();
    const onPress = mock(() => {});
    const { container } = render(
      <Button loading onPress={onPress}>
        Saving
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Saving" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(container.querySelector("svg.animate-spin")).not.toBeNull();
    await user.click(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("submits its form when type=submit", async () => {
    const user = userEvent.setup();
    const onSubmit = mock((event: SubmitEvent) => event.preventDefault());
    render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(event.nativeEvent as SubmitEvent);
        }}
      >
        <Button type="submit">Send</Button>
      </form>,
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

const options = [
  { value: "day", label: "Last day" },
  { value: "week", label: "Last week" },
  { value: "month", label: "Last month" },
];

describe("Select", () => {
  it("shows the selected option's label and lists the options when opened", async () => {
    const user = userEvent.setup();
    render(<Select aria-label="Range" onValueChange={() => {}} options={options} value="week" />);
    const trigger = screen.getByRole("button", { name: "Range" });
    expect(trigger.textContent).toContain("Last week");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const listbox = screen.getByRole("listbox");
    const items = within(listbox).getAllByRole("option");
    expect(items.map((item) => item.textContent)).toEqual(["Last day", "Last week", "Last month"]);
    expect(within(listbox).getByRole("option", { name: "Last week" }).getAttribute("aria-selected")).toBe("true");
  });

  it("calls onValueChange with the chosen value and closes", async () => {
    const user = userEvent.setup();
    const onValueChange = mock((_value: string) => {});
    function Harness() {
      const [value, setValue] = useState("day");
      return (
        <Select
          aria-label="Range"
          onValueChange={(next) => {
            onValueChange(next);
            setValue(next);
          }}
          options={options}
          value={value}
        />
      );
    }
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Range" }));
    await user.click(screen.getByRole("option", { name: "Last month" }));
    expect(onValueChange).toHaveBeenCalledWith("month");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Range" }).textContent).toContain("Last month");
  });

  it("does not open when disabled", async () => {
    const user = userEvent.setup();
    const onValueChange = mock((_value: string) => {});
    render(<Select aria-label="Range" disabled onValueChange={onValueChange} options={options} value="day" />);
    const trigger = screen.getByRole("button", { name: "Range" });
    expect(trigger.hasAttribute("disabled")).toBe(true);
    await user.click(trigger);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("shows the placeholder when no value is chosen", () => {
    render(<Select aria-label="Range" onValueChange={() => {}} options={options} placeholder="Pick a range" value="" />);
    expect(screen.getByRole("button", { name: "Range" }).textContent).toContain("Pick a range");
  });

  it("closes on Escape without changing the value", async () => {
    const user = userEvent.setup();
    const onValueChange = mock((_value: string) => {});
    render(<Select aria-label="Range" onValueChange={onValueChange} options={options} value="day" />);
    await user.click(screen.getByRole("button", { name: "Range" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  // happy-dom has no layout, so the boxes are stubbed: the trigger sits at
  // y=500 and a 60px list was placed (as Almach does) 280px above it.
  function stubBoxes(listTop: number, listHeight: number) {
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const rect = (top: number, height: number) =>
        ({ top, bottom: top + height, left: 0, right: 200, width: 200, height, x: 0, y: top, toJSON() {} }) as DOMRect;
      if (this.getAttribute("role") === "listbox") {
        const margin = Number.parseFloat(this.style.marginTop || "0");
        return rect(listTop + margin, listHeight);
      }
      if (this.getAttribute("aria-haspopup") === "listbox") return rect(500, 36);
      return original.call(this);
    };
    return () => {
      HTMLElement.prototype.getBoundingClientRect = original;
    };
  }

  it("moves a short list that opens above down next to its trigger", async () => {
    const restore = stubBoxes(500 - 6 - 280, 60);
    try {
      const user = userEvent.setup();
      render(<Select aria-label="Range" onValueChange={() => {}} options={options} value="day" />);
      await user.click(screen.getByRole("button", { name: "Range" }));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      const list = screen.getByRole("listbox");
      // 280px reserved minus the 60px list: 220px of gap removed.
      expect(list.style.marginTop).toBe("220px");
    } finally {
      restore();
    }
  });

  it("leaves a list that opens below where Almach put it", async () => {
    const restore = stubBoxes(500 + 36 + 6, 60);
    try {
      const user = userEvent.setup();
      render(<Select aria-label="Range" onValueChange={() => {}} options={options} value="day" />);
      await user.click(screen.getByRole("button", { name: "Range" }));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      expect(screen.getByRole("listbox").style.marginTop).toBe("0px");
    } finally {
      restore();
    }
  });
});

describe("ToggleGroup", () => {
  function Harness({ onChange }: { onChange: (value: string) => void }) {
    const [value, setValue] = useState("list");
    return (
      <ToggleGroup
        aria-label="View"
        onValueChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        value={value}
      >
        <ToggleGroupItem value="list">List</ToggleGroupItem>
        <ToggleGroupItem value="grid">Grid</ToggleGroupItem>
        <ToggleGroupItem disabled value="map">
          Map
        </ToggleGroupItem>
      </ToggleGroup>
    );
  }

  const pressed = (name: string) => screen.getByRole("radio", { name }).getAttribute("aria-checked");

  it("renders a single-choice group with the value selected", () => {
    render(<Harness onChange={() => {}} />);
    expect(screen.getByRole("radiogroup", { name: "View" })).toBeTruthy();
    expect(pressed("List")).toBe("true");
    expect(pressed("Grid")).toBe("false");
  });

  it("calls onValueChange with the item value and moves the selection", async () => {
    const user = userEvent.setup();
    const onChange = mock((_value: string) => {});
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Grid" }));
    expect(onChange).toHaveBeenCalledWith("grid");
    expect(pressed("Grid")).toBe("true");
    expect(pressed("List")).toBe("false");
  });

  it("keeps one item selected when the selected item is clicked again", async () => {
    const user = userEvent.setup();
    const onChange = mock((_value: string) => {});
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "List" }));
    // React Aria may re-report the current value; it never reports another one or none.
    for (const [value] of onChange.mock.calls) expect(value).toBe("list");
    expect(pressed("List")).toBe("true");
  });

  it("ignores a disabled item", async () => {
    const user = userEvent.setup();
    const onChange = mock((_value: string) => {});
    render(<Harness onChange={onChange} />);
    const map = screen.getByRole("radio", { name: "Map" });
    expect(map.hasAttribute("disabled")).toBe(true);
    await user.click(map);
    expect(onChange).not.toHaveBeenCalled();
    expect(pressed("List")).toBe("true");
  });
});

describe("Checkbox", () => {
  it("reflects checked and reports changes", async () => {
    const user = userEvent.setup();
    const onCheckedChange = mock((_checked: boolean) => {});
    function Harness() {
      const [checked, setChecked] = useState(false);
      return (
        <Checkbox
          aria-label="Accept"
          checked={checked}
          onCheckedChange={(next) => {
            onCheckedChange(next);
            setChecked(next);
          }}
        />
      );
    }
    render(<Harness />);
    const box = screen.getByRole("checkbox", { name: "Accept" }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await user.click(box);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(box.checked).toBe(true);
    await user.click(box);
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    expect(box.checked).toBe(false);
  });

  it("stays as given when controlled without a handler", async () => {
    const user = userEvent.setup();
    render(<Checkbox aria-label="Fixed" checked />);
    const box = screen.getByRole("checkbox", { name: "Fixed" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await user.click(box);
    expect(box.checked).toBe(true);
  });

  it("does not change when disabled", async () => {
    const user = userEvent.setup();
    const onCheckedChange = mock((_checked: boolean) => {});
    render(<Checkbox aria-label="Off" disabled onCheckedChange={onCheckedChange} />);
    const box = screen.getByRole("checkbox", { name: "Off" }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    await user.click(box);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});

describe("Input and Textarea", () => {
  it("Input takes typing and turns on error styling only with aria-invalid", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Input aria-label="Plain" />
        <Input aria-invalid aria-label="Bad" />
        <Input aria-invalid="true" aria-label="Bad string" />
        <Input aria-invalid={false} aria-label="Fine" />
      </>,
    );
    const plain = screen.getByRole("textbox", { name: "Plain" }) as HTMLInputElement;
    await user.type(plain, "hello");
    expect(plain.value).toBe("hello");
    expect(plain.className).not.toContain("border-destructive");
    expect(plain.hasAttribute("aria-invalid")).toBe(false);

    for (const name of ["Bad", "Bad string"]) {
      const bad = screen.getByRole("textbox", { name });
      expect(bad.getAttribute("aria-invalid")).toBe("true");
      expect(bad.className).toContain("border-destructive");
    }
    expect(screen.getByRole("textbox", { name: "Fine" }).className).not.toContain("border-destructive");
  });

  it("Textarea turns on error styling only with aria-invalid", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Textarea aria-label="Notes" />
        <Textarea aria-invalid aria-label="Bad notes" />
      </>,
    );
    const notes = screen.getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement;
    await user.type(notes, "line");
    expect(notes.value).toBe("line");
    expect(notes.className).not.toContain("border-destructive");
    const bad = screen.getByRole("textbox", { name: "Bad notes" });
    expect(bad.getAttribute("aria-invalid")).toBe("true");
    expect(bad.className).toContain("border-destructive");
  });
});
