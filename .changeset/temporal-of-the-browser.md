---
"@nuagrid2/core": minor
---

The grid uses the browser's own `Temporal` where there is one, and the polyfill
where there is not. A page of timestamps is drawn about twice as fast in such a
browser.

A filter condition on a date or timestamp column now takes ISO text, such as
`"2026-12-01"` or `"2026-12-01T10:00:00Z"`, and no longer a `Temporal` object
(breaking). Use any date library, and give the grid the text. A query that was
written to a URL as JSON can now be set again as it was read. Text that is not
such a date fails, and the error names the column. The in-memory source also no
longer matches cells that hold `Temporal` objects: a cell holds the same text.
