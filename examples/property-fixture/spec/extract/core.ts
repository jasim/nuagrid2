// Read the rendered grid's row count for the smoke property.
import { extract, type State } from "@antithesishq/bombadil/browser";

export type PageDigest = {
  rowCount: number;
};

export const page = extract((state: State): PageDigest => {
  const rows = state.document.querySelectorAll(
    '[data-testid="grid"] [data-grid-part="row"]',
  );
  return { rowCount: rows.length };
});
