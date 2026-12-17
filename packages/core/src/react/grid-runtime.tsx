// How React owns, shares and reads a grid's runtime.
//
// - `useOwnedGridRuntime` makes a runtime after commit and disposes it.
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
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { LevelId } from "../core/shared";
import { topicPath, type Topic } from "../selectors";
import type { GridRuntime } from "../shell";
import type { GridSchema } from "./schema";

/** A running grid that React can draw: its schema says how each cell renders. */
export type ReactGridRuntime<S extends GridSchema = GridSchema> = GridRuntime<S>;

/**
 * Owns a runtime from a component: one for as long as the component is
 * mounted. `create` runs once, after commit, so it may be an inline function;
 * to start another grid, give the component a new `key`. The result is null
 * until the runtime exists.
 *
 * `<Activity>` unmounts effects when it hides a tree, so a grid that is hidden
 * and shown again is a new one.
 */
export function useOwnedGridRuntime<Runtime extends ReactGridRuntime>(create: () => Runtime): Runtime | null {
  const [runtime, setRuntime] = useState<Runtime | null>(null);

  // A runtime holds resources from the moment it is made, so it is never made
  // in a render React may abandon. StrictMode disposes the first and starts a
  // second. This is not a layout effect because React cleans those up whenever
  // a Suspense boundary hides the grid, which would lose what the user did.
  useEffect(() => {
    const instance = create();
    setRuntime(instance);
    return () => {
      // In this order, so that a tree `<Activity>` keeps never draws a disposed runtime.
      setRuntime(null);
      instance.dispose();
    };
  }, []);

  return runtime;
}

const RuntimeContext = createContext<ReactGridRuntime | null>(null);

export function GridRuntimeProvider({
  runtime,
  children,
}: {
  readonly runtime: ReactGridRuntime;
  readonly children: ReactNode;
}) {
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

export function useGridRuntime(): ReactGridRuntime {
  const runtime = useContext(RuntimeContext);
  if (runtime === null) throw new Error("useGridRuntime must be used inside <GridRuntimeProvider>");
  return runtime;
}

/** The level a cell is drawn in. */
export const GridLevelContext = createContext<LevelId | null>(null);

/** The runtime's current view of `topic`. The component re-renders when that view changes. */
export function useTopic<V>(runtime: ReactGridRuntime, topic: Topic<V>): V {
  // `topic` is usually made during render, so `subscribe` depends on what it
  // names and not on the object. It must stay the same function while the topic
  // names the same thing: React resubscribes when it changes, unsubscribing the
  // last listener evicts the cached view, and the new view, being another
  // object, renders the component again, without end. `getSnapshot` stays the
  // same so that React does not read the view again after every render.
  const [p0, p1, p2, p3, p4] = topicPath(topic);
  const subscribe = useCallback(
    (listener: () => void) => runtime.subscribe(topic, listener),
    [runtime, p0, p1, p2, p3, p4],
  );
  const getSnapshot = useCallback(() => runtime.getSnapshot(topic), [runtime, p0, p1, p2, p3, p4]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
