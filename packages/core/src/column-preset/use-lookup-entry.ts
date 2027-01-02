import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { LookupEntry, ValueLookup } from "../lookup";

/**
 * The entry of `value`, or undefined while it is not loaded. Asks for one that is not,
 * and draws the component again when it comes or changes.
 */
export function useLookupEntry(valueLookup: ValueLookup, value: unknown): LookupEntry | undefined {
  const subscribe = useCallback((listener: () => void) => valueLookup.subscribeEntriesChanged(listener), [valueLookup]);
  const getEntry = () => valueLookup.getEntryForValue(value);
  const entry = useSyncExternalStore(subscribe, getEntry, getEntry);
  const isMissing = entry === undefined && value !== null && value !== "";
  useEffect(() => {
    if (isMissing) askForEntry(valueLookup, value);
  }, [isMissing, valueLookup, value]);
  return entry;
}

/** The values that were asked for in the current task, by the lookup that loads their entries. */
const askedFor = new Map<ValueLookup, Set<unknown>>();

/**
 * Loads the entry of `value` together with every other that is asked for in the same task,
 * so that the cells drawn together are one request. An entry that cannot be loaded is
 * asked for again when a cell with its value is next mounted.
 */
function askForEntry(valueLookup: ValueLookup, value: unknown): void {
  const alreadyAskedFor = askedFor.get(valueLookup);
  if (alreadyAskedFor) {
    alreadyAskedFor.add(value);
    return;
  }

  const values = new Set([value]);
  askedFor.set(valueLookup, values);
  queueMicrotask(() => {
    askedFor.delete(valueLookup);
    // When the load fails, the cells go on showing the stored values.
    valueLookup.loadMissingEntries([...values]).catch(() => {});
  });
}
