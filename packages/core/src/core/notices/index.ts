// Notices: what the host should hear of, once. Nothing comes back from one.

import type { Change } from "../transition";

export type GridNotice =
  /** A level's rows could not be had, or could not be shown. */
  | { readonly notice: "loadFailed"; readonly error: Error }
  /** The host's own code threw where no level is to blame. */
  | { readonly notice: "hostError"; readonly error: Error };

/** The notices that follow from `changes`, in order. */
export function noticesOf(changes: readonly Change[]): readonly GridNotice[] {
  return changes.flatMap((each): readonly GridNotice[] => {
    switch (each.from) {
      case "sync":
        return each.change.error ? [{ notice: "loadFailed", error: each.change.error }] : [];
      case "levels":
        return each.change.what === "dataSourceLevel" && each.change.error
          ? [{ notice: "loadFailed", error: each.change.error }]
          : [];
      case "rows":
      case "disposed":
        return [];
      case "host":
        return [{ notice: "hostError", error: each.error }];
    }
  });
}
