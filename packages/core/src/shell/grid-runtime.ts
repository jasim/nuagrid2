// The grid's runtime: the core's `transition`, run by the shell.

import type { DefaultExpanded } from "../core/shared";
import { createGridState, transition, type GridCommand, type GridReply, type GridStructure } from "../core/transition";
import { createRuntimeShell, type RuntimeShell } from "./runtime";

/** A running grid, and the schema it was started with, which never changes. */
export type GridRuntime<S extends GridStructure = GridStructure> = RuntimeShell<GridCommand, GridReply> & {
  readonly schema: S;
};

export type CreateGridRuntimeOptions<S extends GridStructure = GridStructure> = {
  readonly schema: S;
  /** Which rows are expanded until someone toggles them, including rows that arrive later. Default: all. */
  readonly defaultExpanded?: DefaultExpanded;
};

/**
 * Starts a grid with no rows; `setData` brings them. Whoever starts one
 * disposes it; in React, `useGridRuntimeEffect` does.
 */
export function createGridRuntime<S extends GridStructure>({
  schema,
  defaultExpanded = "all",
}: CreateGridRuntimeOptions<S>): GridRuntime<S> {
  const runtime = createRuntimeShell({ initialState: createGridState(schema, defaultExpanded), transition });
  return { ...runtime, schema };
}
