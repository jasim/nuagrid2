// Public entry point for `core/data-sync`. Re-exports the `DataSync` namespace
// and its public types from `data-sync.ts`.

import type * as dataSync from "./data-sync";

export * as DataSync from "./data-sync";
export type DataSync = dataSync.DataSync;
export type {
  CellEdit,
  CommitOut,
  DraftOrigin,
  FailedWrite,
  FetchOutcome,
  GridRequestsOut,
  ListLoad,
  ListRef,
  PendingChange,
  RequestsOut,
  RowRemoval,
  RowRenamed,
  SyncChange,
  SyncTransition,
  Write,
  WriteState,
} from "./data-sync";
