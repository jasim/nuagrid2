---
"@nuagrid2/core": minor
---

A host can take a key before the grid does. `<NuagridRoot>` has a new prop,
`interceptKey`.

- It is called with a `KeyPress`: `key`, `hasShift`, `hasControl`, `hasAlt` and
  `hasMeta` as the `pressKey` command names them, `location`, where the cursor
  is, and `pressedOn`, what had keyboard focus: `"cursor"` for the cursor's cell
  or row, `"grid"` for the grid's outermost box, or `"levelStatusRetry"` for the
  Retry button of a level that failed.
- Return `"consumed"` to take the key: the browser's own action is prevented and
  the grid does nothing with it. With any other answer the grid uses the key as
  before.
- It is asked about every key in those three places, Escape and Tab included. It
  is not asked about a key in a control the host draws in a cell, while text is
  being composed, or about a `pressKey` command sent with `dispatch`.
- If it throws, the error goes to the runtime's `"error"` listeners and the grid
  uses the key.
- The types `KeyPress` and `KeyInterceptor` are exported from
  `@nuagrid2/core/react`.

Tab and Shift+Tab on the outermost box are how a keyboard user leaves the grid.
A host that takes them there must give keyboard users another way out.
