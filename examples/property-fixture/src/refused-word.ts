// A module of its own, which imports nothing, because the specs import its
// value. Bombadil's runtime for specs has no `Intl`, and `@nuagrid2/core`, which
// `orders-store.ts` imports, needs one when it is loaded.

/** The store refuses to save a text that has this word in it. */
export const REFUSED_WORD = "refused";
