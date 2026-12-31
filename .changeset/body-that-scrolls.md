---
"@nuagrid2/core": patch
---

In a grid created with `mountedRows: "reported"`, Page Down, and holding the
rows in view in place, now also work on a page whose `body` scrolls because
`html` has `overflow: hidden`.
