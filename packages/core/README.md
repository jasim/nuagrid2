# @strata/core

A minimal package skeleton: a framework-agnostic core, a React renderer, and
the dev/test lanes around them.

- `src/core` — one pure function, `greeting(name)`, with no React or DOM.
- `src/react` — one component, `<Greeting name />`, which only renders the
  core value.

Both are placeholders. Replace them with the real domain.

```ts
import { greeting } from "@strata/core";
import { Greeting } from "@strata/core/react";
import "@strata/core/index.css";
```

## Development

From the repository root:

```sh
pnpm dev         # Vite library build in watch mode
pnpm build       # dist/ with JS, .d.ts and index.css
pnpm test        # Vitest unit and DOM tests
pnpm test:fc     # fast-check property suites (*.fc.test.ts)
pnpm typecheck
pnpm bench
```

The package has a private `strata:source` export condition. In dev, tests and
linked apps read `src/` through it; published consumers get `dist/`.
