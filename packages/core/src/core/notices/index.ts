// Notices: what the host should hear of, once. Nothing comes back from one.

import type { GridChange } from "../transition";

export type GridNotice =
  /** A level's rows could not be had, or could not be shown. */
  | { readonly kind: "loadFailed"; readonly error: Error }
  /** The host's own code threw where no level is to blame. */
  | { readonly kind: "hostError"; readonly error: Error };

/** The notices that follow from `changes`, in order. */
export function noticesOf(changes: readonly GridChange[]): readonly GridNotice[] {
  return changes.flatMap((each): readonly GridNotice[] => {
    switch (each.kind) {
      case "sync":
        return each.change.error ? [{ kind: "loadFailed", error: each.change.error }] : [];
      case "levels":
        return each.change.kind === "dataSourceLevel" && each.change.error
          ? [{ kind: "loadFailed", error: each.change.error }]
          : [];
      case "rows":
      case "disposed":
        return [];
      case "hostError":
        return [{ kind: "hostError", error: each.error }];
    }
  });
}
