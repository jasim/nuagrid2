// What must hold after every transition, in one place, for every property test
// to call. `brokenLaws` is to a transition what `brokenRules` is to a state: it
// says which of the proposal's laws the transition broke, each by its number.
//
// The laws it checks here are 5 (late results do nothing), 6 (topics are
// complete) and 7 (valid), that a refused command changed nothing, and Focus:
// a result never takes keyboard focus. Only a command, the user's or the
// host's, may move focus; a fetch that answers late must not take it from
// wherever the user is. The
// others are checked by the tests that drive a session or the shell. Like
// `brokenRules`, it never throws on a transition that breaks a law: it says which.
//
// Law 6 reads every topic at the state before and after, and asks
// `covers`, the rule the shell's store follows stated apart from it, of each topic whose
// view differs. Views are compared as the store compares them, with
// `shallowEqual`: one that compares equal wakes nobody.

import type { GridInput, GridState, GridTransition } from "../src/core/transition";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import { Invalidation, select, topics, type Topic } from "../src/selectors";
import { shallowEqual } from "../src/shell/store/snapshot-store";
import { covers } from "./covers";
import { brokenRules } from "./valid";

/** Every topic of `state` that can be read: the grid, the open levels, the cursor, and each open level with each of its listed rows and their cells. */
export function allTopics(state: GridState): readonly Topic[] {
  const found: Topic[] = [topics.grid(), topics.openLevels(), topics.cursor()];
  for (const path of OpenLevels.paths(state.openLevels)) {
    found.push(topics.level(path), topics.rowSequence(path), topics.listedRows(path));
    const rows = state.rowsByLevel.get(path);
    if (!rows) continue; // Law 7 names an open level with no listed rows.
    for (const { id, values } of ListedRows.between(rows, 0, ListedRows.count(rows))) {
      found.push(topics.row(id), topics.rowValues(id));
      for (const colId of Object.keys(values)) found.push(topics.cell(id, colId));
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
    const invalidated = countOf(made.invalidation);
    if (invalidated > 0) broken.push(`Law 5: ${ticket} invalidated ${invalidated} topics.`);
  }

  // A refused command changed nothing.
  if (!made.reply.ok && made.state !== before) {
    broken.push(`A command refused as ${made.reply.refusal.why} did not return the state it was given.`);
  }

  // Law 6: a topic that shows something else after is covered by the invalidation.
  // After dispose only `grid` need be covered: the shell lets go of every watcher
  // once it is told the grid ended, so nobody is left to miss another topic, and
  // naming each level would cost as many entries as levels were open.
  const checked = made.state.life === "disposed" ? [topics.grid()] : [...allTopics(before), ...allTopics(made.state)];
  const uncovered = new Set<string>();
  for (const topic of checked) {
    if (!shallowEqual(select(before, topic), select(made.state, topic)) && !covers(made.invalidation, topic)) {
      uncovered.add(`Law 6: ${JSON.stringify(topic)} shows something else, and the invalidation does not cover it.`);
    }
  }
  broken.push(...uncovered);

  // Focus: a result makes no `dom` notice that takes focus.
  if (input.kind === "result") {
    const focusTaken = made.notices.filter((notice) => notice.kind === "dom" && notice.request.kind === "focusCursor").length;
    if (focusTaken > 0) broken.push(`Focus: a result for ticket ${input.ticket} made ${focusTaken} dom notices that take focus.`);
  }

  // Law 7: the state it made is valid.
  for (const rule of brokenRules(made.state)) broken.push(`Law 7: ${rule}`);

  return broken;
}

/** How many topics and sets of topics `invalidation` names. */
export function countOf(invalidation: Invalidation): number {
  let count = 0;
  Invalidation.forEachPath(invalidation, () => count++);
  return count;
}
