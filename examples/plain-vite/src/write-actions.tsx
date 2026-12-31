import { useGridRuntime, type LevelPath } from "@nuagrid2/core/react";

/** Retry and Cancel edit for a write that was not saved, named by its level and id. For use anywhere under the grid's provider. */
export function WriteActions({ path, writeId }: { path: LevelPath; writeId: number }) {
  const runtime = useGridRuntime();
  // The mark tells the grid that a press here is the buttons' own and does not move the cursor.
  return (
    <span className="write-actions" data-grid-own-pointer="">
      <button type="button" onClick={() => runtime.retryWrite(path, writeId)}>
        Retry
      </button>
      <button type="button" onClick={() => runtime.cancelWrite(path, writeId)}>
        Cancel edit
      </button>
    </span>
  );
}
