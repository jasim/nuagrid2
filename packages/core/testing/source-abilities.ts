import type { SourceAbilities } from "../src/core/transition";

/** What a data source without a `commit` can do, for a grid that no test writes to. */
export const READ_ONLY: SourceAbilities = { writableLevelNames: [], shapes: {} };
