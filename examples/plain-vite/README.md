# Plain Vite example

A minimal Vite + React app that renders the `@strata/core/react` stub.

```sh
pnpm dev            # from the repository root; library watch + this app with HMR
pnpm example:dev    # only this app; reads packages/core/src
pnpm example:build  # builds the package, then this app against dist/
pnpm example:scale  # builds both, and opens the scale page
```

The scale page (`scale.html`) draws as many rows, columns and nested levels as
you ask for, and shows what they cost.
[docs/measuring.md](../../docs/measuring.md) walks through it.
