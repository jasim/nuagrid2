// Data sync: what is fetched for each level, and how that went. The only
// entry to this directory, whose one other file holds the rules.

import * as dataSync from "./data-sync";

export type DataSync = dataSync.DataSync;
export const DataSync = dataSync;
export type { LevelLoad, SyncChange, SyncTransition } from "./data-sync";
