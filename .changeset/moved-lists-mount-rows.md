---
"@nuagrid2/core": patch
---

In a grid created with `mountedRows: "reported"`, the rows under a row are drawn
at once when a sort, or a row collapsed above them, brings them into view. They
were blank until the next scroll.
