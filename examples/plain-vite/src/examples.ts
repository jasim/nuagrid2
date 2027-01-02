// The pages of the playground, in the order its navigation lists them. `vite.config.ts` builds the pages listed here
// and no others, so a page that was built always has a link to it.

export const EXAMPLE_GROUPS = [
  {
    name: "Rows and levels",
    examples: [
      {
        file: "index.html",
        title: "Orders and their lines",
        summary:
          "Orders in pages of five, each with its lines as a level under it. Most of what the grid does is here.",
      },
      {
        file: "order-lines.html",
        title: "First lines and a link",
        summary: "Each order shows only its first three lines. The link in their heading opens all of them.",
      },
      {
        file: "groups.html",
        title: "Orders in groups",
        summary: "The same orders under headings, grouped by the columns you choose, with a grand total below them.",
      },
      {
        file: "accounts.html",
        title: "Chart of accounts",
        summary:
          "Accounts under accounts, as a tree of one level. An account can be moved, added under another and removed.",
      },
    ],
  },
  {
    name: "Finding and choosing",
    examples: [
      {
        file: "pages.html",
        title: "Sort, search and pages",
        summary: "77 orders, ten at a time, with a search field that belongs to the page and a total on each page.",
      },
      {
        file: "lookups.html",
        title: "Names from a server",
        summary:
          "The orders hold customer ids. The grid asks a slow server for the names, and searches it as you type.",
      },
      {
        file: "selection.html",
        title: "Ways to select rows",
        summary: "The same orders four times, to compare what the user can select them with.",
      },
      {
        file: "open.html",
        title: "Opening rows and links",
        summary: "A list to read. Enter or a press opens an order, or the customer that its link names.",
      },
    ],
  },
  {
    name: "Performance",
    examples: [
      {
        file: "scale.html",
        title: "Very large grids",
        summary: "Draws as many rows, columns and levels as you ask for, and measures what they cost.",
      },
    ],
  },
] as const;

export type Example = (typeof EXAMPLE_GROUPS)[number]["examples"][number];
export type ExampleFile = Example["file"];

export const EXAMPLES: readonly Example[] = EXAMPLE_GROUPS.flatMap(({ examples }): readonly Example[] => examples);

export const exampleAt = (file: ExampleFile): Example => EXAMPLES.find((example) => example.file === file)!;
