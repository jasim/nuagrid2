// Smoke property: the grid renders its rows in every state.
import { always, type Formula } from "@antithesishq/bombadil";
import { page, type PageDigest } from "../extract/core.ts";

export const gridRenders: Formula = always(() => {
  const digest = page.current as PageDigest;
  return digest.rowCount > 0;
});
