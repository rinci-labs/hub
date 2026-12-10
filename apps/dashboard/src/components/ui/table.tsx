import type { ComponentProps } from "react";
import { Table as AlmachTable } from "@almach/ui/table";

/** Tables here sit inside cards, which already draw the frame, so Almach's own
 *  border around the table is dropped. */
function Table(props: ComponentProps<typeof AlmachTable>) {
  return (
    <div className="[&>div]:rounded-none [&>div]:border-0">
      <AlmachTable {...props} />
    </div>
  );
}

const TableHeader = AlmachTable.Header;
const TableBody = AlmachTable.Body;
const TableRow = AlmachTable.Row;
const TableHead = AlmachTable.Head;
const TableCell = AlmachTable.Cell;
const TableCaption = AlmachTable.Caption;

export { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption };
