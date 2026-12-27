// Public entry point for `core/effects`. Re-exports declarative effect types,
// result types, and effect derivation functions.

export {
  allEffects,
  createCommitFailure,
  createFailure,
  effectFor,
  hasRequestOut,
  NO_EFFECTS,
  recomputeEffectsOfChangedLevels,
  type GridEffect,
  type GridEffects,
  type EffectResult,
  type EffectResultOf,
  type Ticket,
} from "./effects";
