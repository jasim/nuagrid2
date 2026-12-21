// The grid's runtime: the core's `transition`, run by the shell over a host's data source.

import type { DataSource } from "../core/data-source";
import { createGridState, transition, type GridStructure } from "../core/transition";
import { createDataSourceEffectRunners } from "./effect-runners";
import { createRuntimeShell, type RuntimeShell } from "./runtime-shell";
import { reportHostError } from "./store/listener-set";

/** A running grid, and the schema it was started with, which never changes. */
export type GridRuntime<S extends GridStructure = GridStructure> = RuntimeShell & {
  readonly schema: S;
};

export type GridRuntimeOptions<S extends GridStructure = GridStructure> = {
  readonly schema: S;
  /** Where the rows are. The grid fetches the rows of each level as it opens it. */
  readonly dataSource: DataSource;
  /** Whether rows show their detail levels until someone toggles them, including rows that arrive later. Default: false. */
  readonly detailsExpandedByDefault?: boolean;
};

/**
 * Starts a grid, which fetches its first rows at once: those of a data source
 * that answers at once are there when this returns. Whoever starts a grid
 * disposes it; in React, `useOwnedGridRuntime` does.
 *
 * It never throws for what the data source does. A fetch that fails, or brings
 * rows the grid cannot show, is reported with `reportError` and shows in the
 * level's `status`, and the level keeps the rows it had.
 */
export function createGridRuntime<S extends GridStructure>({
  schema,
  dataSource,
  detailsExpandedByDefault = false,
}: GridRuntimeOptions<S>): GridRuntime<S> {
  const runtime = createRuntimeShell({
    initialState: createGridState(schema, detailsExpandedByDefault),
    transition,
    effectRunners: createDataSourceEffectRunners(dataSource),
    onNotice: (notice) => {
      switch (notice.kind) {
        case "loadFailed":
        case "hostError":
          reportHostError(notice.error);
          return;
      }
    },
    onFault: (error) => reportHostError(error),
  });
  return { ...runtime, schema };
}
