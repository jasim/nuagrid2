// The grid's runtime: the core's `transition`, run by the shell over a host's data source.

import type { DataSource } from "../core/data-source";
import {
  createInteraction,
  type Interaction,
  type InteractionOptions,
  type PageRequest,
  type Query,
} from "../core/shared";
import { createGridState, transition, type GridStructure, type SourceAbilities } from "../core/transition";
import { createDataSourceEffectRunners } from "./effect-runners";
import { createRuntimeShell, type RuntimeShell } from "./runtime-shell";

/** A running grid, with the schema, the choice of mounted rows and the `Interaction` it was started with, which never change. */
export type GridRuntime<Schema extends GridStructure = GridStructure> = RuntimeShell &
  Interaction & {
    readonly schema: Schema;
    /** Whether a renderer mounts every row or reports those it has mounted. */
    readonly mountedRows: "all" | "reported";
  };

export type GridRuntimeOptions<Schema extends GridStructure = GridStructure> = InteractionOptions & {
  readonly schema: Schema;
  /** Where the rows are. The grid fetches the rows of each level as it opens it. */
  readonly dataSource: DataSource;
  /** Whether rows show their detail levels until someone toggles them, including rows that arrive later. A level says otherwise in its own `options`. Default: false. */
  readonly areDetailsExpandedByDefault?: boolean;
  /** Whether the rows under a row of its own level (`RowNode.depth`) are listed until someone collapses it, including rows that arrive later. A level says otherwise in its own `options`. Default: true. */
  readonly areRowsExpandedByDefault?: boolean;
  /** What each level asks for first, by level name, such as a list's usual sort. Every level of that name opens with it. Default: an empty query. */
  readonly initialQueries?: Readonly<Record<string, Query>>;
  /** Which page each level opens at, by level name. Default: page 1. */
  readonly initialPages?: Readonly<Record<string, PageRequest>>;
  /**
   * Which rows have elements on the page. Default: `"all"`, which suits a short
   * list, a print view and a test. With `"reported"` the renderer mounts only the
   * rows in view and reports them with `setMountedRows`, and the lines of an
   * expanded row are fetched only while the row is mounted.
   */
  readonly mountedRows?: "all" | "reported";
};

/**
 * Starts a grid, which fetches its first rows at once: those of a data source
 * that answers at once are there when this returns. Whoever starts a grid
 * disposes it; in React, `useOwnedGridRuntime` does.
 *
 * It never throws for what the data source does. A fetch that fails, or brings
 * rows the grid cannot show, is an `error` event and shows in the level's
 * `status`, and the level keeps the rows it had. No listener can be there yet
 * for what fails before this returns: that goes to `globalThis.reportError`.
 */
export function createGridRuntime<Schema extends GridStructure>({
  schema,
  dataSource,
  areDetailsExpandedByDefault = false,
  areRowsExpandedByDefault = true,
  initialQueries,
  initialPages,
  mountedRows = "all",
  ...interactionOptions
}: GridRuntimeOptions<Schema>): GridRuntime<Schema> {
  const interaction = createInteraction(interactionOptions);
  const runtime = createRuntimeShell({
    initialState: createGridState(
      schema,
      areDetailsExpandedByDefault,
      abilitiesOf(dataSource, schema),
      areRowsExpandedByDefault,
      initialQueries,
      initialPages,
      mountedRows,
      interaction,
    ),
    transition,
    effectRunners: createDataSourceEffectRunners(dataSource),
  });
  return { ...runtime, ...interaction, schema, mountedRows };
}

/** What `dataSource` says of the levels of `schema`, with the defaults filled in. Without a `commit` no level can be written, whatever it says. */
function abilitiesOf({ commit, levelAbilities = {} }: DataSource, { levels }: GridStructure): SourceAbilities {
  return {
    writableLevelNames: commit
      ? Object.keys(levels).filter((levelName) => levelAbilities[levelName]?.canWrite !== false)
      : [],
  };
}
