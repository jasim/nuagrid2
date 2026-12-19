// What must hold after every transition, in one place, for every property test
// to call. `brokenLaws` is to a transition what `brokenRules` is to a state: it
// says which of the proposal's laws the transition broke, each by its number.
//
// The laws it checks here are 5 (late results do nothing), 6 (topics are
// complete) and 7 (valid), and that a refused command changed nothing. The
// others are checked by the tests that drive a session or the shell. Like
// `brokenRules`, it never throws on a transition that breaks a law: it says which.
//
// Law 6 asks the shell's own store. Nothing exports the rule by which an
// invalidation covers a topic: the store applies it inside `notify`, to the
// prefix of each topic's path. So the check reads every topic from a real
// `SnapshotStore` at the state before, which caches its view; tells the store
// the invalidation at the state after; and then asks which topics it holds a
// view of that is not the view `select` gives. Those are the topics the
// invalidation left out.

import type { GridInput, GridState, GridTransition } from "../src/core/transition";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import { select, topics, type Topic } from "../src/selectors";
import { createSnapshotStore, shallowEqual } from "../src/shell/store/snapshot-store";
import { brokenRules } from "./valid";

/** Every topic of `state` that can be read: the grid, the open levels, the cursor, and each open level with each of its listed rows and their cells. */
export function allTopics(state: GridState): readonly Topic[] {
  const found: Topic[] = [topics.grid(), topics.openLevels(), topics.cursor()];
  for (const levelId of OpenLevels.ids(state.openLevels)) {
    found.push(topics.level(levelId), topics.rowSequence(levelId), topics.listedRows(levelId));
    const rows = state.rowsByLevel.get(levelId);
    if (!rows) continue; // Law 7 names an open level with no listed rows.
    for (const { id, values } of ListedRows.between(rows, 0, ListedRows.count(rows))) {
      found.push(topics.row(levelId, id), topics.rowValues(levelId, id));
      for (const colId of Object.keys(values)) found.push(topics.cell(levelId, id, colId));
    }
  }
  return found;
}

/** Empty when the transition `made` from `before` and `input` kept every law, otherwise a sentence for each broken one. */
export function brokenLaws(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const broken: string[] = [];

  // Law 5: a result that nobody waits for does nothing.
  if (input.kind === "result" && !before.effects.has(input.ticket)) {
    const ticket = `A result for ticket ${input.ticket}, which the state does not list,`;
    if (made.state !== before) broken.push(`Law 5: ${ticket} did not return the state it was given.`);
    if (made.notices.length > 0) broken.push(`Law 5: ${ticket} made ${made.notices.length} notices.`);
    if (made.invalidation.length > 0) broken.push(`Law 5: ${ticket} invalidated ${made.invalidation.length} topics.`);
  }

  // A refused command changed nothing.
  if (!made.reply.ok && made.state !== before) {
    broken.push(`A command refused as ${made.reply.refusal.why} did not return the state it was given.`);
  }

  // Law 6: a topic that shows something else after is covered by the invalidation.
  // It is asked only of topics someone can be watching. Not those of a level that was not open before:
  // `OpenLevels` never gives a level id twice, so no one can hold one. And once the grid is disposed, only
  // the grid's: the shell lets go of every watcher when it is told the grid ended. The proposal's law has
  // neither exception; `invalidatedBy` relies on both.
  const isWatchable = (topic: Topic) => !("levelId" in topic) || OpenLevels.byId(before.openLevels, topic.levelId) !== undefined;
  const checked =
    made.state.life === "disposed" ? [topics.grid()] : [...allTopics(before), ...allTopics(made.state)].filter(isWatchable);
  const uncovered = new Set<string>();
  const store = createSnapshotStore<GridState>({ select });
  for (const topic of checked) store.getSnapshot(before, topic);
  store.notify(made.state, made.invalidation);
  for (const topic of checked) {
    if (!shallowEqual(store.getSnapshot(made.state, topic), select(made.state, topic))) {
      uncovered.add(`Law 6: ${JSON.stringify(topic)} shows something else, and the invalidation does not cover it.`);
    }
  }
  broken.push(...uncovered);

  // Law 7: the state it made is valid.
  for (const rule of brokenRules(made.state)) broken.push(`Law 7: ${rule}`);

  return broken;
}
