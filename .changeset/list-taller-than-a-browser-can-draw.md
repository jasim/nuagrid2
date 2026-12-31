---
"@nuagrid2/core": minor
---

In a grid created with `mountedRows: "reported"`, the outermost list may have
any number of rows. Browsers cannot draw a list of any height: Chrome puts rows
out of line above about 16,700,000 px, and Firefox dropped most of the list
above about 17,900,000 px.

- A list that is taller than 6,000,000 px, which is about 181,000 rows of 33 px,
  is drawn that tall. The wheel and the keys move it as far as in a short list.
  A drag of the scrollbar goes to about the same part of the list, and the first
  and the last row are reached exactly. After a very long way by the wheel alone
  the thumb of the scrollbar can be a little off its place, until the next drag.
- The rows under one expanded row may still not be taller than 6,000,000 px
  together.
- The README lists what can go wrong in such a list in rare cases, as when one
  order has thousands of lines.
