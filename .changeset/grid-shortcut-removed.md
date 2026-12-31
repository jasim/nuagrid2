---
"@nuagrid2/core": minor
---

A React host makes the grid's runtime itself and draws it, so it always holds
the runtime: to send commands, read views, wait for a fetch or listen to events.
The `<Grid>` component, which made a runtime and kept it to itself, is removed.

Breaking change, with what to write instead.
`<Grid schema={schema} dataSource={orders} />` is:

```tsx
const runtime = useOwnedGridRuntime(() =>
  createGridRuntime({ schema, dataSource: orders }),
);
if (!runtime) return null;
return (
  <GridRuntimeProvider runtime={runtime}>
    <NuagridRoot />
  </GridRuntimeProvider>
);
```

- `detailsExpandedByDefault` is an option of `createGridRuntime`. `className`
  and `style` are props of `<NuagridRoot>`.
- The runtime is made once. To start another grid, with another schema or data
  source, give the component that makes it a new `key`, as `<Grid>` needed.
- The type `GridProps` is removed. The props of `<NuagridRoot>` are the type
  `NuagridRootProps`, and `GridRuntimeOptions` is exported as before.
