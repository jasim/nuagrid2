---
"@nuagrid2/core": minor
---

Keyboard focus stays in the grid when the cursor goes to none. When a refresh
leaves no row for the cursor, or the host sends
`{ do: "moveCursor", to: null }`, while the cursor's cell or row has focus, the
grid's outermost box takes focus, and the next key that moves the cursor puts it
on the first cell. Focus that is anywhere else, such as in a field of the
host's, stays there.

A `dom` notice can now carry the request `{ kind: "returnFocusToGrid" }`, which
asks a renderer for this. One that switches on `DomRequest.kind` needs a case
for it.
