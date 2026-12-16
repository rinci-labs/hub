import { describe, expect, it } from "bun:test";
import { screen } from "@testing-library/react";
import { useState } from "react";

import { TableFilters } from "@/components/kit";
import { pickFilter, renderPage } from "../pages-core/helpers";

function Harness() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  return (
    <>
      <TableFilters
        filters={[
          {
            label: "Status",
            value: status,
            onChange: setStatus,
            options: [
              { value: "all", label: "All" },
              { value: "active", label: "Active" },
            ],
          },
        ]}
        search={{ value: search, onChange: setSearch, placeholder: "Search things" }}
        shown={status === "all" ? 4 : 1}
        total={4}
      />
      <output data-testid="state">{`${search}|${status}`}</output>
    </>
  );
}

describe("TableFilters", () => {
  it("filters from a menu, shows the choice on the button, and resets everything", async () => {
    const { user } = renderPage(<Harness />);
    expect(screen.getByText("4 rows")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();

    await pickFilter(user, "Status", "Active");
    expect(screen.getByRole("button", { name: "Status: Active" })).toBeTruthy();
    expect(screen.getByText("1 of 4 rows")).toBeTruthy();

    await user.type(screen.getByRole("searchbox", { name: "Search things" }), "ab");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByTestId("state").textContent).toBe("|active");

    await user.type(screen.getByRole("searchbox", { name: "Search things" }), "x");
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByTestId("state").textContent).toBe("|all");
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });
});
