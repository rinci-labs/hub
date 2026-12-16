import { describe, expect, it, mock } from "bun:test";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ResourceTable, type ResourceColumn, type ResourceTableProps, type RowAction } from "@/components/kit/resource-table";

interface Domain {
  id: string;
  name: string;
  status: string;
  created: string;
}

const rows: Domain[] = [
  { id: "1", name: "alpha.test", status: "Verified", created: "2026-01-01" },
  { id: "2", name: "beta.test", status: "Pending", created: "2026-02-01" },
];

const primary: ResourceColumn<Domain> = { id: "name", header: "Domain", cell: (row) => row.name };
const columns: ResourceColumn<Domain>[] = [
  { id: "status", header: "Status", cell: (row) => row.status },
  { id: "created", header: "Created", cell: (row) => row.created, hideOnCard: true, align: "end" },
];

function renderTable(overrides: Partial<ResourceTableProps<Domain>> = {}) {
  return render(
    <ResourceTable<Domain>
      aria-label="Domains"
      columns={columns}
      primary={primary}
      rowKey={(row) => row.id}
      rows={rows}
      {...overrides}
    />,
  );
}

const table = () => screen.getByRole("table", { name: "Domains" });
const cards = () => screen.getByRole("list", { name: "Domains" });

describe("ResourceTable", () => {
  it("renders every row in both the table and the card layout", () => {
    renderTable();
    const tableRows = within(table()).getAllByRole("row");
    // Header row plus one per data row.
    expect(tableRows).toHaveLength(3);
    expect(within(table()).getByRole("columnheader", { name: "Domain" })).toBeTruthy();
    expect(within(table()).getByRole("columnheader", { name: "Status" })).toBeTruthy();
    expect(within(table()).getByRole("cell", { name: "alpha.test" })).toBeTruthy();
    expect(within(table()).getByRole("cell", { name: "Pending" })).toBeTruthy();

    const items = within(cards()).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText("alpha.test")).toBeTruthy();
    expect(within(items[1]!).getByText("beta.test")).toBeTruthy();
    expect(within(items[1]!).getByText("Pending")).toBeTruthy();
  });

  it("leaves hideOnCard columns out of the cards but keeps them in the table", () => {
    renderTable();
    expect(within(table()).getByRole("columnheader", { name: "Created" })).toBeTruthy();
    expect(within(table()).getByRole("cell", { name: "2026-01-01" })).toBeTruthy();
    expect(within(cards()).queryByText("Created")).toBeNull();
    expect(within(cards()).queryByText("2026-01-01")).toBeNull();
    expect(within(cards()).getAllByText("Status")).toHaveLength(2);
  });

  it("leaves a field out of a card when isEmpty says the row has no value", () => {
    renderTable({
      columns: [
        { id: "status", header: "Status", cell: (row) => row.status, isEmpty: (row) => row.status === "Pending" },
      ],
    });
    // Two rows; only the one with a value shows the Status label on its card.
    expect(within(cards()).getAllByText("Status")).toHaveLength(1);
    expect(within(cards()).queryByText("Pending")).toBeNull();
    // The table keeps the column for every row.
    expect(within(table()).getByRole("cell", { name: "Pending" })).toBeTruthy();
  });

  it("right-aligns columns with align: end", () => {
    renderTable();
    expect(within(table()).getByRole("columnheader", { name: "Created" }).className).toContain("text-right");
    expect(within(table()).getByRole("columnheader", { name: "Status" }).className).toContain("text-left");
    expect(within(table()).getByRole("cell", { name: "2026-01-01" }).className).toContain("text-right");
  });

  it("shows the empty state's title, description and action", () => {
    renderTable({
      rows: [],
      empty: {
        title: "No domains yet",
        description: "Add a domain to start receiving mail.",
        action: <button type="button">Add domain</button>,
      },
    });
    expect(screen.getByText("No domains yet")).toBeTruthy();
    expect(screen.getByText("Add a domain to start receiving mail.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add domain" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("renders the empty table when there are no rows and no empty state", () => {
    renderTable({ rows: [] });
    expect(within(table()).getAllByRole("row")).toHaveLength(1);
    expect(within(cards()).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("shows a busy skeleton while loading", () => {
    const { container } = renderTable({ loading: true });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("alpha.test")).toBeNull();
    const busy = container.querySelector('[aria-busy="true"]');
    expect(busy).not.toBeNull();
    expect(busy!.children).toHaveLength(3);
  });

  it("has no actions column without actions", () => {
    renderTable();
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBeNull();
    expect(within(table()).queryByText("Actions")).toBeNull();
  });

  it("names the actions menu after rowLabel, with a fallback", () => {
    const actions = () => [{ label: "Edit", onSelect: () => {} }];
    const { unmount } = renderTable({ actions, rowLabel: (row) => row.name });
    expect(within(table()).getByRole("button", { name: "Actions for alpha.test" })).toBeTruthy();
    expect(within(cards()).getByRole("button", { name: "Actions for beta.test" })).toBeTruthy();
    expect(within(table()).getByRole("columnheader", { name: "Actions" })).toBeTruthy();
    unmount();

    renderTable({ actions });
    expect(within(table()).getAllByRole("button", { name: "Actions for this row" })).toHaveLength(2);
  });

  it("renders no menu button for a row whose action list is empty", () => {
    renderTable({
      actions: (row) => (row.id === "1" ? [{ label: "Edit", onSelect: () => {} }] : []),
      rowLabel: (row) => row.name,
    });
    expect(within(table()).getByRole("button", { name: "Actions for alpha.test" })).toBeTruthy();
    expect(within(table()).queryByRole("button", { name: "Actions for beta.test" })).toBeNull();
  });

  it("opens the row menu, lists its actions and runs the chosen one", async () => {
    const user = userEvent.setup();
    const edit = mock(() => {});
    const remove = mock(() => {});
    const archive = mock(() => {});
    const onRowClick = mock((_row: Domain) => {});
    const actions = (_row: Domain): RowAction[] => [
      { label: "Edit", onSelect: edit },
      { label: "Archive", onSelect: archive, disabled: true },
      { label: "Delete", onSelect: remove, destructive: true },
    ];
    renderTable({ actions, rowLabel: (row) => row.name, onRowClick });

    await user.click(within(table()).getByRole("button", { name: "Actions for alpha.test" }));
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Edit", "Archive", "Delete"]);

    const archiveItem = within(menu).getByRole("menuitem", { name: "Archive" });
    expect(archiveItem.getAttribute("aria-disabled")).toBe("true");
    expect(within(menu).getByRole("menuitem", { name: "Delete" }).className).toContain("text-destructive");
    expect(within(menu).getByRole("menuitem", { name: "Edit" }).className).not.toContain("text-destructive");

    await user.click(archiveItem);
    expect(archive).not.toHaveBeenCalled();

    await user.click(within(menu).getByRole("menuitem", { name: "Delete" }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
    // Opening the menu and choosing from it does not open the row.
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("calls onRowClick with the row from both the table row and the card", async () => {
    const user = userEvent.setup();
    const onRowClick = mock((_row: Domain) => {});
    renderTable({ onRowClick });
    await user.click(within(table()).getByRole("cell", { name: "beta.test" }));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick.mock.calls[0]![0]).toBe(rows[1]!);

    await user.click(within(cards()).getByText("alpha.test"));
    expect(onRowClick).toHaveBeenCalledTimes(2);
    expect(onRowClick.mock.calls[1]![0]).toBe(rows[0]!);
  });

  it("does not call onRowClick for clicks on buttons or links inside the row", async () => {
    const user = userEvent.setup();
    const onRowClick = mock((_row: Domain) => {});
    const inner = mock(() => {});
    renderTable({
      onRowClick,
      primary: {
        id: "name",
        header: "Domain",
        cell: (row) => (
          <>
            <button onClick={inner} type="button">
              Copy {row.name}
            </button>
            <a href="#docs">Docs for {row.name}</a>
          </>
        ),
      },
      actions: () => [{ label: "Edit", onSelect: () => {} }],
      rowLabel: (row) => row.name,
    });
    await user.click(within(table()).getByRole("button", { name: "Copy alpha.test" }));
    await user.click(within(cards()).getByRole("button", { name: "Copy beta.test" }));
    await user.click(within(table()).getByRole("link", { name: "Docs for alpha.test" }));
    await user.click(within(table()).getByRole("button", { name: "Actions for alpha.test" }));
    expect(inner).toHaveBeenCalledTimes(2);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("shrinks fit columns to their content and lets the others share the rest", () => {
    renderTable({
      columns: [
        { id: "status", header: "Status", cell: (row) => row.status, fit: true },
        { id: "created", header: "Created", cell: (row) => row.created },
      ],
    });
    expect(table().className).toContain("table-auto");
    expect(table().className).not.toContain("table-fixed");
    const status = within(table()).getByRole("columnheader", { name: "Status" });
    expect(status.className).toContain("w-px");
    expect(status.className).toContain("whitespace-nowrap");
    const statusCell = within(table()).getByRole("cell", { name: "Pending" });
    expect(statusCell.className).toContain("w-px");
    // A fit cell holds its content directly, without the truncating wrapper.
    expect(statusCell.querySelector(".truncate")).toBeNull();

    const created = within(table()).getByRole("cell", { name: "2026-01-01" });
    expect(created.className).not.toContain("w-px");
    expect(created.querySelector(".truncate")?.textContent).toBe("2026-01-01");
    expect(created.querySelector(".grid-cols-\\[minmax\\(0\\,1fr\\)\\]")).not.toBeNull();
  });

  it("hides showFrom columns in narrow tables but keeps them on the cards", () => {
    renderTable({
      columns: [
        { id: "status", header: "Status", cell: (row) => row.status },
        { id: "created", header: "Created", cell: (row) => row.created, showFrom: "4xl" },
      ],
    });
    const header = within(table()).getByRole("columnheader", { name: "Created" });
    expect(header.className).toContain("hidden");
    expect(header.className).toContain("@4xl/rt:table-cell");
    const cell = within(table()).getByRole("cell", { name: "2026-01-01" });
    expect(cell.className).toContain("@4xl/rt:table-cell");
    expect(within(table()).getByRole("columnheader", { name: "Status" }).className).not.toContain("hidden");
    expect(within(cards()).getByText("2026-01-01")).toBeTruthy();
  });

  it("maps every showFrom option to a full container class", () => {
    const options = ["3xl", "4xl", "5xl", "6xl"] as const;
    renderTable({
      columns: options.map((size) => ({ id: size, header: `From ${size}`, cell: () => size, showFrom: size })),
    });
    for (const size of options) {
      expect(within(table()).getByRole("columnheader", { name: `From ${size}` }).className).toContain(
        `@${size}/rt:table-cell`,
      );
    }
  });

  it("end-aligns numeric columns with tabular figures", () => {
    renderTable({
      columns: [{ id: "count", header: "Count", cell: (row) => row.id, numeric: true, fit: true }],
    });
    const header = within(table()).getByRole("columnheader", { name: "Count" });
    expect(header.className).toContain("text-right");
    expect(header.className).toContain("tabular-nums");
    expect(within(table()).getByRole("cell", { name: "1" }).className).toContain("tabular-nums");
  });

  it("lets align override the numeric default", () => {
    renderTable({
      columns: [{ id: "count", header: "Count", cell: (row) => row.id, numeric: true, align: "start" }],
    });
    expect(within(table()).getByRole("columnheader", { name: "Count" }).className).toContain("text-left");
  });

  it("renders an inline row action next to the menu without opening the row", async () => {
    const user = userEvent.setup();
    const onRowClick = mock((_row: Domain) => {});
    const verify = mock((_row: Domain) => {});
    renderTable({
      onRowClick,
      rowLabel: (row) => row.name,
      actions: () => [{ label: "Edit", onSelect: () => {} }],
      rowAction: (row) =>
        row.status === "Pending" ? (
          <button onClick={() => verify(row)} type="button">
            Verify
          </button>
        ) : null,
    });
    const verifyButtons = within(table()).getAllByRole("button", { name: "Verify" });
    expect(verifyButtons).toHaveLength(1);
    expect(verifyButtons[0]!.closest("tr")?.textContent).toContain("beta.test");
    // It sits in the narrow actions cell, beside the menu.
    const actionsCell = verifyButtons[0]!.closest("td")!;
    expect(actionsCell.className).toContain("w-px");
    expect(within(actionsCell).getByRole("button", { name: "Actions for beta.test" })).toBeTruthy();
    expect(within(cards()).getAllByRole("button", { name: "Verify" })).toHaveLength(1);

    await user.click(verifyButtons[0]!);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0]![0]).toBe(rows[1]!);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("adds the actions column for a row action alone", () => {
    renderTable({ rowAction: () => <button type="button">Go</button> });
    expect(within(table()).getByRole("columnheader", { name: "Actions" })).toBeTruthy();
    expect(within(table()).getAllByRole("button", { name: "Go" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBeNull();
  });

  it("opens a row with Enter or Space", async () => {
    const user = userEvent.setup();
    const onRowClick = mock((_row: Domain) => {});
    renderTable({ onRowClick });
    const row = within(table()).getAllByRole("row")[1]!;
    row.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onRowClick).toHaveBeenCalledTimes(2);
    expect(onRowClick.mock.calls[0]![0]).toBe(rows[0]!);
  });

  it("renders the table with the Rinci UI table primitives", () => {
    renderTable();
    // Rinci UI's Table root wraps the table in its bordered, scrollable frame.
    expect(table().parentElement?.className).toContain("overflow-auto");
    expect(table().querySelector("thead")).toBeTruthy();
  });
});
