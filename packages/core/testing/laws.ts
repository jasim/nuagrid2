// What must hold after every transition, in one place, for every property test
// to call. `brokenLaws` is to a transition what `brokenRules` is to a state: it
// says which of the proposal's laws the transition broke, each by its number.
//
// The laws it checks here are 5 (late results do nothing), 6 (topics are
// complete) and 7 (valid), that a refused command changed nothing, Promises:
// each waits for exactly one level, which has a fetch out, until it ends, ends
// once, and ends when a fetch of that level is answered; Events: the
// host is told of the cursor once, exactly when it is somewhere else; and Focus:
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
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import type { LevelPath, PromiseId } from "../src/core/shared";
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

  broken.push(...brokenPromises(before, input, made).map((each) => `Promises: ${each}`));

  // Events: `cursorChanged` is there once when the cursor's place differs, with the new place, and otherwise not at
  // all. A grid that ended lets go of its cursor, which is no move.
  const [placeBefore, placeAfter] = [before, made.state].map((state) => JSON.stringify(select(state, topics.cursor())));
  const told = made.notices.flatMap((notice) => (notice.kind === "cursorChanged" ? [JSON.stringify(notice.location)] : []));
  const toTell = made.state.life === "disposed" || placeBefore === placeAfter ? [] : [placeAfter];
  if (told.join() !== toTell.join()) broken.push(`Events: the cursor went from ${placeBefore} to ${placeAfter}, and the notices say [${told.join()}].`);

  // Focus: a result makes no `dom` notice that takes focus.
  if (input.kind === "result") {
    const focusTaken = made.notices.filter((notice) => notice.kind === "dom" && notice.request.kind === "focusCursor").length;
    if (focusTaken > 0) broken.push(`Focus: a result for ticket ${input.ticket} made ${focusTaken} dom notices that take focus.`);
  }

  // Law 7: the state it made is valid.
  for (const rule of brokenRules(made.state)) broken.push(`Law 7: ${rule}`);

  return broken;
}

/**
 * The promises that wait for the levels of `state`, each as often as it waits, with the level: those that would end if
 * it closed. One that waits with no fetch out for its level is not held, since no answer would end it.
 */
function heldPromises(state: GridState): readonly { readonly promiseId: PromiseId; readonly path: LevelPath }[] {
  return OpenLevels.paths(state.openLevels).flatMap((path) => {
    if (!DataSync.fetchOut(state.sync, DataSync.topListOf(path))) return [];
    const { report } = DataSync.close(state.sync, path);
    return report.flatMap((change) => (change.kind === "promiseEnded" ? [{ promiseId: change.promiseId, path }] : []));
  });
}

/**
 * Of the promises held before and the one made now, each is held for one level
 * after, or ended now, and nothing else is either. Kept by every transition of
 * a session, this says that every promise made waits for exactly one level or
 * has ended exactly once: a new id is one never given before. And an answer ends
 * every promise that waits for its level, also when another fetch must follow.
 */
function brokenPromises(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const broken: string[] = [];
  const heldBefore = heldPromises(before);
  const heldAfter = heldPromises(made.state);
  const ended = made.notices.filter((notice) => notice.kind === "promiseEnded");
  const promiseId = made.reply.ok ? made.reply.promiseId : undefined;

  const isAsked = input.kind === "command" && input.command.do === "refetchImmediate" && made.reply.ok;
  if (isAsked !== (promiseId !== undefined)) broken.push(`the reply ${isAsked ? "gives none to a command that asks for one" : "gives one that nothing asked for"}.`);
  if (promiseId !== undefined && promiseId < before.nextNumber) broken.push(`${promiseId} is made, and may have been made before.`);
  if (made.state.nextNumber < Math.max(before.nextNumber, (promiseId ?? 0) + 1)) broken.push(`the next number, ${made.state.nextNumber}, may have been given already.`);

  const due = [...heldBefore.map((each) => each.promiseId), ...(promiseId === undefined ? [] : [promiseId])];
  const found = [...heldAfter.map((each) => each.promiseId), ...ended.map((each) => each.promiseId)];
  for (const each of new Set([...due, ...found])) {
    const count = found.filter((other) => other === each).length;
    if (!due.includes(each)) broken.push(`${each} is held or ends, and was neither held before nor made now.`);
    else if (count !== 1) broken.push(`${each} is held or ends ${count} times after the transition, not once.`);
  }

  // An answer ends each promise that waits for its level, "error" when the host is told of an error and "ready" when not. Any
  // other promise that ends was waiting on a level that is gone.
  const answered = input.kind === "result" ? before.effects.get(input.ticket) : undefined;
  const answeredPath = answered?.kind === "fetch" ? answered.path : undefined;
  const outcomeOfAnswer = made.notices.some((notice) => notice.kind === "error") ? "error" : "ready";
  for (const { promiseId: heldId, path } of heldBefore) {
    const outcome = ended.find((each) => each.promiseId === heldId)?.outcome;
    if (path === answeredPath) {
      if (outcome !== outcomeOfAnswer) broken.push(`${heldId} ${outcome ? `ends "${outcome}"` : "does not end"}, and the answer to its fetch calls for "${outcomeOfAnswer}".`);
    } else if (outcome !== undefined && (outcome !== "disposed" || DataSync.loadAt(made.state.sync, DataSync.topListOf(path)) !== undefined)) {
      broken.push(`${heldId} ends "${outcome}", and its fetch was not answered${outcome === "disposed" ? " nor its level closed" : ""}.`);
    }
  }
  return broken;
}

/** How many topics and sets of topics `invalidation` names. */
export function countOf(invalidation: Invalidation): number {
  let count = 0;
  Invalidation.forEachPath(invalidation, () => count++);
  return count;
}
