// Public entry point for `core/notices`. Re-exports the notice types and
// `noticesOf`, which derives notices from a completed transition.

export { noticesOf, type DomNotice, type DomRequest, type GridNotice, type PromiseOutcome } from "./notices";
