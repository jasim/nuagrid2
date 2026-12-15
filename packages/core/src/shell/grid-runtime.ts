// The grid's runtime: the core's `transition`, run by the shell over a host's adapter.

import type { GridAdapter } from "../core/data-source";
import type { DefaultExpanded } from "../core/shared";
import { createGridState, transition, type GridCommand, type GridReply, type GridStructure } from "../core/transition";
import { adapterEffects } from "./effects";
import { createRuntimeShell, type RuntimeShell } from "./runtime";
import { reportListenerError } from "./store/listener-set";

/** A running grid, and the schema it was started with, which never changes. */
export type GridRuntime<S extends GridStructure = GridStructure> = RuntimeShell<GridCommand, GridReply> & {
  readonly schema: S;
};

export type CreateGridRuntimeOptions<S extends GridStructure = GridStructure> = {
  readonly schema: S;
  /** Where the rows are. The grid fetches the rows of each level as it opens it. */
  readonly dataSource: GridAdapter;
  /** Which rows are expanded until someone toggles them, including rows that arrive later. Default: all. */
  readonly defaultExpanded?: DefaultExpanded;
};

/**
 * Starts a grid, which fetches its first rows at once: those of a data source
 * that answers at once are there when this returns. Whoever starts a grid
 * disposes it; in React, `useGridRuntimeEffect` does.
 *
 * It never throws for what the data source does. A fetch that fails, or brings
 * rows the grid cannot show, is reported with `reportError` and shows in the
 * level's `status`, and the level keeps the rows it had.
 */
export function createGridRuntime<S extends GridStructure>({
  schema,
  dataSource,
  defaultExpanded = "all",
}: CreateGridRuntimeOptions<S>): GridRuntime<S> {
  const runtime = createRuntimeShell({
    initialState: createGridState(schema, defaultExpanded),
    transition,
    effects: adapterEffects(dataSource),
    onNotice: ({ error }) => reportListenerError(error),
    onFault: (error) => reportListenerError(error),
  });
  return { ...runtime, schema };
}
