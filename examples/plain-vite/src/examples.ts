// The pages of the playground, in navigation order. `vite.config.ts` builds only the pages listed here,
// so every built page has a navigation link.

export const EXAMPLE_GROUPS = [
  {
    name: "Rows and levels",
    examples: [
      {
        file: "index.html",
        title: "Orders and line items",
        summary:
          "Paginated orders (5 per page) with nested editable line items, plus live runtime status and commands below.",
      },
      {
        file: "order-lines.html",
        title: "Nested level links",
        summary:
          "Each order shows only its first 3 line items, and the link in the nested heading opens the full list for that order.",
      },
      {
        file: "groups.html",
        title: "Grouped orders",
        summary: "Orders grouped by one or two columns, with collapsible group headers and a grand total row.",
      },
      {
        file: "accounts.html",
        title: "Chart of accounts",
        summary:
          "A single-level tree of accounts where you can expand branches, change an account's parent, add child accounts, and remove rows.",
      },
    ],
  },
  {
    name: "Finding and choosing",
    examples: [
      {
        file: "pages.html",
        title: "Sorting, search, and pagination",
        summary:
          "77 orders paginated 10 per page, with column sorting, an external search input, and a per-page total row.",
      },
      {
        file: "lookups.html",
        title: "Server-backed lookups",
        summary:
          "Each order stores a customer ID, and the lookup resolves names and searches customers against a simulated slow server.",
      },
      {
        file: "selection.html",
        title: "Row selection modes",
        summary: "Four row selection configurations on the same orders dataset.",
      },
      {
        file: "open.html",
        title: "Row and link activation",
        summary:
          "Clicking a row or pressing Enter opens the order, and clicking a customer link or pressing Enter on it opens that customer.",
      },
    ],
  },
  {
    name: "Performance",
    examples: [
      {
        file: "scale.html",
        title: "Large grid benchmarks",
        summary:
          "Render grids of configurable row, column, and nesting sizes, and measure render, keyboard, edit, and scroll times.",
      },
    ],
  },
] as const;

export type Example = (typeof EXAMPLE_GROUPS)[number]["examples"][number];
export type ExampleFile = Example["file"];

export const EXAMPLES: readonly Example[] = EXAMPLE_GROUPS.flatMap(({ examples }): readonly Example[] => examples);

export const exampleAt = (file: ExampleFile): Example => EXAMPLES.find((example) => example.file === file)!;
