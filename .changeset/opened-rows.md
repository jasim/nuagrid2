---
"@nuagrid2/core": minor
---

The user can open a row, with Enter or with a press, and the grid tells the host
which. A level asks for it with `activatesRowsOn`:

```tsx
orders: {
  name: "orders",
  options: { activatesRowsOn: ["enter", "press"] },
  // …
}

runtime.on("rowActivated", ({ row, path }) => openOrder(row.values.id));
```

- Enter opens the row from a cell that has nothing of its own to do: one that
  Enter does not edit, that has no action and that does not expand the row. A
  cursor on the whole row opens it too.
- A press opens the row when the button is released on a cell. It does not when
  a modifier key is held, the press opened an editor, text in the cell was
  marked, or the press was on a link or a form control.
- Records and computed records can be opened. A heading, a total and a new row
  that is not saved cannot.
- The command `activateRow` opens a row by its `rowId`, whatever
  `activatesRowsOn` says. It saves an open edit first, and is refused with
  `notActivatable` for a row that cannot be opened.
- Without `activatesRowsOn` every key and press does what it did. With it and no
  `"rowActivated"` listener, nothing happens.
- The type `RowActivationGesture` is exported from `@nuagrid2/core` and
  `@nuagrid2/core/react`.
