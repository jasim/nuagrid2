// Freezes a state so that a write to it throws in tests (law 1: only
// `transition` makes a state).
//
// It freezes every plain object and array it can reach, and skips a value that
// is already frozen with what is under it, so freezing each state of a session
// costs what the last transition made.
//
// It does not reach into class instances (`PersistentMap`, `NodeTable`, `NodeArrangement`,
// `Error`), `Map`, `Set`, `WeakMap` or functions. So nothing held in a `PersistentMap` is
// frozen by it: a `PersistentMap` gives its entries only through `forEach`, which visits
// all of them each time, and `diff`, which passes over a key whose value was
// replaced. Going through one would cost as many entries as it has on every
// state. A caller that knows what a `PersistentMap` holds freezes it by name: `session.ts`
// does so for the `ListedRows` of each open level, which are plain objects.
// What stays unfrozen is the rest of a `PersistentMap` (the loads of `DataSync`, the
// records of `OpenLevels`, the effects), a level's `NodeTable` and the `WeakMap`
// in a `RowListing`, which fills when a row is first read.

/** `value`, with every plain object and array reachable from it frozen. */
export function deepFreeze<Value>(value: Value): Value {
  if (!isPlain(value) || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const field of Object.values(value)) deepFreeze(field);
  return value;
}

function isPlain(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return true;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
