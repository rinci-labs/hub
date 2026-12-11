import { describe, expect, it, mock } from "bun:test";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";

describe("Badge", () => {
  it("renders its text as a pill and keeps caller classes", () => {
    render(<Badge className="text-signal">Active</Badge>);
    const badge = screen.getByText("Active");
    expect(badge.className).toContain("rounded-4xl");
    expect(badge.className).toContain("uppercase");
    expect(badge.className).toContain("text-signal");
  });
});

describe("Alert", () => {
  it("is an alert with title and description", () => {
    render(
      <Alert variant="destructive">
        <AlertTitle>Could not save</AlertTitle>
        <AlertDescription>The server refused the change.</AlertDescription>
      </Alert>,
    );
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Could not save")).toBeTruthy();
    expect(within(alert).getByText("The server refused the change.")).toBeTruthy();
    expect(alert.className).toContain("text-destructive");
  });
});

describe("Card", () => {
  it("renders the header, title, description, content and footer", () => {
    render(
      <Card>
        <CardHeader>
          <CardTitle>Usage</CardTitle>
          <CardDescription>This month</CardDescription>
        </CardHeader>
        <CardContent>42 requests</CardContent>
        <CardFooter>
          <Button>Details</Button>
        </CardFooter>
      </Card>,
    );
    expect(screen.getByRole("heading", { name: "Usage" })).toBeTruthy();
    expect(screen.getByText("This month")).toBeTruthy();
    expect(screen.getByText("42 requests")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
  });
});

describe("Table", () => {
  it("renders an accessible table", () => {
    render(
      <Table aria-label="Keys">
        <TableCaption>API keys</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Created</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>ci</TableCell>
            <TableCell>today</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Name", "Created"]);
    expect(within(table).getByRole("cell", { name: "ci" })).toBeTruthy();
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(screen.getByText("API keys")).toBeTruthy();
  });
});

describe("Skeleton, Separator, Avatar, Label", () => {
  it("Skeleton is hidden from assistive tech and rounded", () => {
    const { container } = render(<Skeleton className="h-4" />);
    const skeleton = container.firstElementChild!;
    expect(skeleton.getAttribute("aria-hidden")).toBe("true");
    expect(skeleton.className).toContain("rounded-lg");
    expect(skeleton.className).toContain("h-4");
  });

  it("Separator is a separator with its orientation", () => {
    render(
      <>
        <Separator />
        <Separator orientation="vertical" />
      </>,
    );
    const separators = screen.getAllByRole("separator", { hidden: true });
    expect(separators.length).toBeGreaterThanOrEqual(1);
    const vertical = separators.find((node) => node.getAttribute("aria-orientation") === "vertical");
    expect(vertical).toBeTruthy();
  });

  it("Avatar shows its image and fallback", () => {
    render(
      <Avatar>
        <AvatarImage alt="Ada" src="data:image/png;base64,iVBORw0KGgo=" />
        <AvatarFallback>AL</AvatarFallback>
      </Avatar>,
    );
    expect(screen.getByRole("img", { name: "Ada" })).toBeTruthy();
    expect(screen.getByText("AL")).toBeTruthy();
  });

  it("Label names its control", () => {
    render(
      <>
        <Label htmlFor="token">Token</Label>
        <input id="token" />
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Token" })).toBeTruthy();
  });
});

describe("Dialog", () => {
  it("renders nothing while closed", () => {
    render(
      <Dialog onOpenChange={() => {}} open={false}>
        <DialogContent>
          <DialogTitle>Hidden</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the title, description and body, labelled by the title", () => {
    render(
      <Dialog onOpenChange={() => {}} open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Message details</DialogTitle>
            <DialogDescription>Received today</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p>Body text</p>
          </DialogBody>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Message details" });
    expect(within(dialog).getByText("Received today")).toBeTruthy();
    expect(within(dialog).getByText("Body text")).toBeTruthy();
  });

  it("DialogFooter's Close button closes the dialog", async () => {
    const user = userEvent.setup();
    const onOpenChange = mock((_open: boolean) => {});
    render(
      <Dialog onOpenChange={onOpenChange} open>
        <DialogContent hideClose>
          <DialogHeader>
            <DialogTitle>Log line</DialogTitle>
          </DialogHeader>
          <DialogBody>details</DialogBody>
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>,
    );
    const buttons = screen.getAllByRole("button", { name: "Close" });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]!);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("DialogFooter has no Close button by default but keeps its children", () => {
    render(
      <Dialog onOpenChange={() => {}} open>
        <DialogContent hideClose>
          <DialogTitle>Log line</DialogTitle>
          <DialogFooter>
            <Button>Copy</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const onOpenChange = mock((_open: boolean) => {});
    render(
      <Dialog onOpenChange={onOpenChange} open>
        <DialogContent>
          <DialogTitle>Log line</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("Tooltip", () => {
  it("shows its content when the trigger gets keyboard focus", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delay={0}>
        <Tooltip>
          <Tooltip.Trigger asChild>
            <Button aria-label="Refresh">R</Button>
          </Tooltip.Trigger>
          <Tooltip.Content>Refresh now</Tooltip.Content>
        </Tooltip>
      </TooltipProvider>,
    );
    expect(screen.queryByRole("tooltip")).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Refresh" }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Refresh now");
  });
});
