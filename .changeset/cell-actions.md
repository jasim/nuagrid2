---
"@nuagrid2/core": minor
---

A cell can have an action that the user runs from the keyboard, such as opening
the customer that it names. A column says so with `activation`:

```tsx
text({
  id: "customer",
  name: "Customer",
  edit: "none",
  activation: {
    canActivate: (row) => row.values.customerId != null,
    run: ({ row }) => openCustomer(row.values.customerId),
  },
});
```

- Enter runs it on a cell that Enter does not edit, and it comes before
  expanding the row. On a cell that Enter edits, Space runs the action. A column
  that can be edited gives Enter to the action by leaving `"enter"` out of
  `edit.startsOn`. In the column with the expansion control Space is always the
  control's.
- Where `canActivate` says no, the key does what it does without an action.
  Omitted: every record and new row has the action. A computed record, a heading
  and a total never have it.
- `run` is given `{ value, row, path }`. It is called while the key is being
  handled, so it may open a browser tab. What it throws or rejects with goes to
  the runtime's `"error"` listeners.
- It works without React as well, from the `pressKey` command.
- `activation` had another shape before, with `startsOn` and `describe`, which
  nothing read. That shape is gone, and so is the `activation` prop that
  `renderCell` was given, which was always null.
- The types `CellActivation` and `CellActivationContext` are exported from
  `@nuagrid2/core` and `@nuagrid2/core/react`.
