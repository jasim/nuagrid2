---
"@nuagrid2/core": minor
---

A column's `parseText` may return a promise, for a column that has to ask a
server what a pasted text means. The cells are settled when the user pastes, and
are written once every one of them has its answer. `onPasted` is called then.
`placePaste` now gives a promise of what it placed (breaking).
