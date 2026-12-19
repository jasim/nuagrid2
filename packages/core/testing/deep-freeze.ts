// Freezes a state so that a write to it throws in tests (law 1: only
// `transition` makes a state).
//
// It freezes every plain object and array it can reach, and skips a value that
// is already frozen with what is under it, so freezing each state of a session
// costs what the last transition made.
//
// It does not reach into class instances (`PMap`, `NodeTable`, `NodeArrangement`,
// `Error`), `Map`, `Set`, `WeakMap` or functions. So nothing held in a `PMap` is
// frozen, which is most of a state: a `PMap` gives its entries only through
// `forEach`, which visits all of them each time, and `diff`, which passes over a
// key whose value was replaced. Going through one would cost as many entries as
// it has on every state. Nor is the `WeakMap` in a `RowListing` frozen, which
// fills when a row is first read.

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
