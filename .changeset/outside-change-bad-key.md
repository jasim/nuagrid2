---
"@strata/core": patch
---

A "rows changed outside" report whose `changedUnder` the grid cannot read (a key that is empty or not a string, or a value that is neither "all" nor a list) now reaches the host as a `hostError` notice, and the grid fetches again every level open under `path`, as for `changedUnder: "all"`. Before, such a key was dropped without a word and only the rest was fetched again; a value that was not a list made the grid fault. `SomeRows<Name>` names "some rows of a level, or all of them" (`OutsideRowsChange.changedUnder` is a `SomeRows<RowKey>`).
