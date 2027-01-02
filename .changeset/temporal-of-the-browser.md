---
"@nuagrid2/core": minor
---

The grid uses the browser's own `Temporal` where there is one, and the polyfill
where there is not. A page of timestamps is drawn about twice as fast in such a
browser.

`Temporal` is exported from `@nuagrid2/core` and `@nuagrid2/core/react`. Make
the dates and timestamps of a `FilterValue` or a cell with it, and no longer
with your own copy of the polyfill (breaking): a filter does not know the values
of another copy.
