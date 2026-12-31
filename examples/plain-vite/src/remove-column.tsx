import { rowKeyOf } from "@nuagrid2/core";
import { text, useGridRuntime, type CellRenderProps, type GridSchema } from "@nuagrid2/core/react";

/** Removes the row it is drawn in, a new one too. The blank row has none: there is nothing to remove yet. A total has none either, as it has no value in this column. */
function RemoveButton({ path, row }: CellRenderProps) {
  const runtime = useGridRuntime();
  if (row.kind === "draft" && row.source.writeId === null) return null;
  // The mark tells the grid that a press here is the button's own and does not move the cursor. Keyboard focus stays
  // where it is too: on this button it would be lost when the row goes.
  return (
    <button
      type="button"
      className="row-button"
      data-grid-own-pointer=""
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void runtime.removeRows(path, [rowKeyOf(row.id)])}
    >
      Remove
    </button>
  );
}

const removeColumn = text({
  id: "remove",
  name: "",
  edit: "none",
  width: { minimum: 80, maximum: 80 },
  renderCell: (props) => <RemoveButton {...props} />,
});

/** `schema` with a last column in each level that has a Remove button in each row. */
export function addRemoveColumn(schema: GridSchema): GridSchema {
  const levels = Object.entries(schema.levels).map(([levelName, level]) => [
    levelName,
    { ...level, columns: [...level.columns, removeColumn] },
  ]);
  return { ...schema, levels: Object.fromEntries(levels) };
}
