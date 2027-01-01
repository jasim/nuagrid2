---
"@nuagrid2/core": patch
---

Typing a date over a date cell keeps the first digit. It was lost, so typing
`15122026` over a date saved 5 December. A column whose editor has an input that
only the browser can type into says so with `edit.isOpeningKeyLeftToBrowser`.
