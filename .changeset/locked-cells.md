---
"@nuagrid2/core": minor
---

A column can lock its cell on some rows. Its `edit` takes a condition,
`canEdit`, which is given the row and says whether the user can edit the cell
there:

```ts
number({
  id: "amount",
  name: "Amount",
  edit: { canEdit: (row) => !row.values.isPosted },
});
```

- No editor opens on a locked cell, by a key, a press or `openEdit`, which is
  refused with `notEditable`. Its view has `isEditable: false`, and in React it
  has `aria-readonly`. Without `canEdit` a column is as it was.
- It may read the row and nothing else, because the grid asks again only when
  the row changes.
- An edit that is open when its cell becomes locked ends, and what was typed is
  saved unless the column cannot parse it.
- When a refetch leaves out the cursor's row, a row whose cells are all locked
  is not kept for the cursor.
- It cannot make a cell editable that is not, such as one of a total. A host's
  `writeCells` still writes to a locked cell.
