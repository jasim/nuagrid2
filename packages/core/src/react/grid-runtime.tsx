// How React owns, shares and reads a grid's runtime.
//
// - `useGridRuntimeEffect` makes a runtime after commit and disposes it.
// - `GridRuntimeProvider` hands it to the components that draw the grid.
// - `useTopic` reads one of its views as React state.
//
// The host owns the runtime, so its toolbars and scripts call `dispatch` and
// `read` on the same object the grid is drawn from.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type DependencyList,
  type ReactNode,
} from "react";
import type { TreeNode } from "../core/shared";
import {
  createGridState,
  transition,
  type DefaultExpanded,
  type GridCommand,
  type GridReply,
} from "../core/transition";
import type { Topic } from "../selectors";
import { createGridRuntime as createShellRuntime, type GridRuntime as ShellRuntime } from "../shell";
import type { GridSchema } from "./schema";

/** A running grid, and the schema it was started with, which never changes. */
export type GridRuntime = ShellRuntime<GridCommand, GridReply> & {
  readonly schema: GridSchema;
};

export type CreateGridRuntimeOptions = {
  readonly schema: GridSchema;
  readonly data: readonly TreeNode[];
  /** Which rows start expanded. Default: all. */
  readonly defaultExpanded?: DefaultExpanded;
};

/**
 * Starts a grid. Whoever starts one disposes it; in React, `useGridRuntimeEffect` does.
 *
 * TEMPORARY (pre-core): the shell's own `createGridRuntime` replaces this once
 * it takes a schema and an adapter.
 */
export function createGridRuntime({ schema, data, defaultExpanded = "all" }: CreateGridRuntimeOptions): GridRuntime {
  const runtime = createShellRuntime({
    initialState: createGridState(schema, data, defaultExpanded),
    transition,
  });
  return { ...runtime, schema };
}

/**
 * Owns a runtime from a component. `create` runs after commit, and again only
 * when `deps` change, so it may be an inline function over inline values. The
 * result is null until the runtime of the current `deps` exists: a grid is
 * gone from the page before its runtime is disposed.
 */
export function useGridRuntimeEffect(create: () => GridRuntime, deps: DependencyList): GridRuntime | null {
  const [owned, setOwned] = useState<{ readonly runtime: GridRuntime; readonly deps: DependencyList } | null>(null);

  // A runtime holds resources from the moment it is made, so it is never made
  // in a render React may abandon. StrictMode disposes the first and starts a
  // second. This is not a layout effect because React cleans those up whenever
  // a Suspense boundary hides the grid, which would lose what the user did.
  useEffect(() => {
    const runtime = create();
    setOwned({ runtime, deps });
    return () => runtime.dispose();
  }, deps);

  return owned && sameDeps(owned.deps, deps) ? owned.runtime : null;
}

function sameDeps(a: DependencyList, b: DependencyList): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

const RuntimeContext = createContext<GridRuntime | null>(null);

export function GridRuntimeProvider({
  runtime,
  children,
}: {
  readonly runtime: GridRuntime;
  readonly children: ReactNode;
}) {
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

export function useGridRuntime(): GridRuntime {
  const runtime = useContext(RuntimeContext);
  if (!runtime) throw new Error("useGridRuntime must be used inside <GridRuntimeProvider>");
  return runtime;
}

/** The runtime's current view of `topic`. The component re-renders when that view changes. */
export function useTopic<V>(runtime: GridRuntime, topic: Topic<V>): V {
  const watched = useSameTopic(topic);
  const subscribe = useCallback((listener: () => void) => runtime.subscribe(watched, listener), [runtime, watched]);
  const getSnapshot = () => runtime.getSnapshot(watched);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * The same object while `topic` names the same thing, so a topic made during
 * render does not subscribe again. Subscribing again would drop the cached
 * view, and the new one would render the component again, without end.
 */
function useSameTopic<V>(topic: Topic<V>): Topic<V> {
  const { level, row, col } = { level: undefined, row: undefined, col: undefined, ...topic };
  return useMemo(() => topic, [topic.t, level, row, col]);
}
