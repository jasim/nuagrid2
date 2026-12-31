---
"@nuagrid2/core": minor
---

The view of a level has `areDetailsExpandedByDefault`: whether a row of the
level shows its detail levels until someone toggles it, by the option of
`createGridRuntime` or by the last `setAllDetailsExpanded`. A renderer that
mounts only the rows in view needs it to estimate how tall the others are.
