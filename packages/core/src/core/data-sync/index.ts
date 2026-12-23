// Data sync: the user's writes that are not saved, and what is fetched for each
// level and how that went. The only entry to this directory, whose one other
// file holds the rules.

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
  LevelShape,
  ListLoad,
  ListRef,
  PendingChange,
  RequestsOut,
  RowRemoval,
  RowRenamed,
  SyncChange,
  SyncOptions,
  SyncTransition,
  Write,
  WriteState,
} from "./data-sync";
