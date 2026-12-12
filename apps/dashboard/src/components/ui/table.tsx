import type { ComponentProps } from "react";
import { Table as RinciTable } from "@rinci/ui/table";

/** Tables here sit inside cards, which already draw the frame, so Rinci UI's own
 *  border around the table is dropped. */
function Table(props: ComponentProps<typeof RinciTable>) {
  return (
    <div className="[&>div]:rounded-none [&>div]:border-0">
      <RinciTable {...props} />
    </div>
  );
}

const TableHeader = RinciTable.Header;
const TableBody = RinciTable.Body;
const TableRow = RinciTable.Row;
const TableHead = RinciTable.Head;
const TableCell = RinciTable.Cell;
const TableCaption = RinciTable.Caption;

export { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption };
