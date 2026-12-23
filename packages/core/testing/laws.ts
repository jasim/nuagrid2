// What must hold after every transition, in one place, for every property test
// to call. `brokenLaws` is to a transition what `brokenRules` is to a state: it
// says which of the proposal's laws the transition broke, each by its number.
//
// The laws it checks here are 5 (late results do nothing), 6 (topics are
// complete) and 7 (valid), that a refused command changed nothing, Promises:
// each waits for exactly one level, which has a fetch out, until it ends, ends
// once, and ends when a fetch of that level is answered; Events: the
// host is told of the cursor once, exactly when it is somewhere else; and Focus:
// a result never takes keyboard focus, for the cursor or for an editor. Only a command, the user's or the
// host's, may move focus; a fetch that answers late must not take it from
// wherever the user is. Law 13: a write that failed waits for the user, and
// leaves the failed writes only by a retry, a cancel, a newer write to its cell
// or the end of the grid. Level end: what is asked of the data source for a level
// ends with it, and its writes do not. And Writes: a commit stays out until it is
// answered or the grid ends, though its level closes, and the host is then told
// once how each of its writes ended. Edit: an open edit ends by what the user or
// the host does that is to end it, or with its cell, and what was typed is then
// written, unless it was cancelled. Parse: text that cannot be parsed keeps its
// edit open, whatever would save it. The others are checked by the tests that
// drive a session or the shell. Like `brokenRules`, it never throws on a
// transition that breaks a law: it says which.
//
// Law 6 reads every topic at the state before and after, and asks
// `covers`, the rule the shell's store follows stated apart from it, of each topic whose
// view differs. Views are compared as the store compares them, with
// `shallowEquals`: one that compares equal wakes nobody.

import { transition, type GridInput, type GridState, type GridTransition } from "../src/core/transition";
import { Cursor } from "../src/core/cursor";
import { DataSync } from "../src/core/data-sync";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import {
  capabilitiesFor,
  RowId,
  rowKindOf,
  type ColId,
  type CommitOperation,
  type LevelPath,
  type PromiseId,
} from "../src/core/shared";
import { Invalidation, select, topics, type Topic } from "../src/selectors";
import { shallowEquals } from "../src/shell/store/snapshot-store";
import { covers } from "./covers";
import { brokenRules } from "./valid";

/** Every topic of `state` that can be read: the grid, the open levels, the cursor, the failed writes, and each open level with each of its listed rows and their cells. */
export function allTopics(state: GridState): readonly Topic[] {
  const found: Topic[] = [topics.grid(), topics.openLevels(), topics.cursor(), topics.failedWrites()];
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
    if (!shallowEquals(select(before, topic), select(made.state, topic)) && !covers(made.invalidation, topic)) {
      uncovered.add(`Law 6: ${JSON.stringify(topic)} shows something else, and the invalidation does not cover it.`);
    }
  }
  broken.push(...uncovered);

  broken.push(...brokenPromises(before, input, made).map((each) => `Promises: ${each}`));

  // Events: `cursorChanged` is there once when the cursor's place differs, with the new place, and otherwise not at
  // all. A grid that ended lets go of its cursor, which is no move.
  const [placeBefore, placeAfter] = [before, made.state].map((state) => JSON.stringify(select(state, topics.cursor())));
  const told = made.notices.flatMap((notice) =>
    notice.kind === "cursorChanged" ? [JSON.stringify(notice.location)] : [],
  );
  const toTell = made.state.life === "disposed" || placeBefore === placeAfter ? [] : [placeAfter];
  if (told.join() !== toTell.join())
    broken.push(`Events: the cursor went from ${placeBefore} to ${placeAfter}, and the notices say [${told.join()}].`);

  // Focus: a result makes no `dom` notice that takes focus.
  if (input.kind === "result") {
    const focusTaken = made.notices.filter(
      (notice) =>
        notice.kind === "dom" && (notice.request.kind === "focusCursor" || notice.request.kind === "focusCellEditor"),
    ).length;
    if (focusTaken > 0)
      broken.push(`Focus: a result for ticket ${input.ticket} made ${focusTaken} dom notices that take focus.`);
  }

  broken.push(...lostFailedWrites(before, input, made).map((each) => `Law 13: ${each}`));
  broken.push(...brokenLevelEnds(before, input, made).map((each) => `Level end: ${each}`));
  broken.push(...brokenWrites(before, input, made).map((each) => `Writes: ${each}`));

  broken.push(...brokenEdits(before, input, made));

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
    const { changes } = DataSync.close(state.sync, path);
    return changes.flatMap((change) => (change.kind === "promiseEnded" ? [{ promiseId: change.promiseId, path }] : []));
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
  if (isAsked !== (promiseId !== undefined))
    broken.push(
      `the reply ${isAsked ? "gives none to a command that asks for one" : "gives one that nothing asked for"}.`,
    );
  if (promiseId !== undefined && promiseId < before.nextPromiseId)
    broken.push(`${promiseId} is made, and may have been made before.`);
  if (made.state.nextPromiseId < Math.max(before.nextPromiseId, (promiseId ?? 0) + 1))
    broken.push(`the next promise id, ${made.state.nextPromiseId}, may have been given already.`);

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
      if (outcome !== outcomeOfAnswer)
        broken.push(
          `${heldId} ${outcome ? `ends "${outcome}"` : "does not end"}, and the answer to its fetch calls for "${outcomeOfAnswer}".`,
        );
    } else if (
      outcome !== undefined &&
      (outcome !== "disposed" || DataSync.loadAt(made.state.sync, DataSync.topListOf(path)) !== undefined)
    ) {
      broken.push(
        `${heldId} ends "${outcome}", and its fetch was not answered${outcome === "disposed" ? " nor its level closed" : ""}.`,
      );
    }
  }
  return broken;
}

/** Law 13. A retried write is still held, to be saved, and a cancelled one is not. A refused command takes nothing out. */
function lostFailedWrites(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  if (made.state.life === "disposed") return [];
  const failedAfter = new Set(DataSync.failedWrites(made.state.sync).map(({ id }) => id));
  const command = input.kind === "command" && made.reply.ok ? input.command : undefined;
  const saved = editToSave(before, input, made);
  return DataSync.failedWrites(before.sync).flatMap(({ id, path, operation }) => {
    if (failedAfter.has(id)) return [];
    if (operation.kind === "set" && isCellOf(saved, path, operation.rowKey, operation.colId)) return [];
    const isHeld = DataSync.writeAt(made.state.sync, path, id) !== undefined;
    switch (command?.do) {
      case "retryWrite":
        return command.path === path && command.writeId === id && isHeld
          ? []
          : [`write ${id} had failed, and a retry of write ${command.writeId} ${isHeld ? "retried" : "dropped"} it.`];
      case "cancelWrite":
        return command.path === path && command.writeId === id && !isHeld
          ? []
          : [`write ${id} had failed, and a cancel of write ${command.writeId} ${isHeld ? "kept" : "dropped"} it.`];
      case "writeCells":
        return operation.kind === "set" &&
          command.path === path &&
          command.cells.some((cell) => cell.rowKey === operation.rowKey && cell.colId === operation.colId)
          ? []
          : [`write ${id} had failed, and a write to other cells ended that.`];
      default:
        return [`write ${id} had failed, and ${command ? `the command ${command.do}` : "a result"} ended that.`];
    }
  });
}

/** Level end. Its promises are for `brokenPromises`, and a commit that is out for it for `brokenWrites`. */
function brokenLevelEnds(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  if (made.state.life === "disposed") return [];
  const { sync, openLevels } = made.state;
  const saved = editToSave(before, input, made);
  return OpenLevels.paths(before.openLevels)
    .filter((path) => !OpenLevels.isOpen(openLevels, path))
    .flatMap((path) => {
      const broken: string[] = [];
      const { fetches, timer } = DataSync.requestsOut(sync, path);
      if (DataSync.loadAt(sync, DataSync.topListOf(path)) !== undefined || fetches.length > 0 || timer !== null)
        broken.push(`data sync still holds the list, a fetch or the refresh of ${path}.`);
      for (const [rowKey, cells] of DataSync.pendingAt(before.sync, path).cells) {
        for (const [colId, { writeId }] of cells) {
          if (!DataSync.writeAt(sync, path, writeId) && !isCellOf(saved, path, rowKey, colId))
            broken.push(`write ${writeId}, to ${colId} of row "${rowKey}" of ${path}, went with it.`);
        }
      }
      return broken;
    });
}

/**
 * Only its own answer takes a commit out of the effects, before the grid ends. With that
 * answer, and with no other input, the host is told how each write in it ended, in order: "writeSaved", or "writeFailed"
 * of a write that is among the failed ones. Of one that failed it is told nothing when the user has written its cell since.
 */
function brokenWrites(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const broken: string[] = [];
  before.effects.forEach((effect, ticket) => {
    const isAnswered = input.kind === "result" && input.ticket === ticket;
    if (effect.kind === "commit" && made.state.life === "live" && made.state.effects.has(ticket) === isAnswered)
      broken.push(
        `the commit ${ticket} is ${isAnswered ? "out still, though it was" : "not out any more, and was not"} answered.`,
      );
  });

  const told = made.notices.flatMap((notice) =>
    notice.kind === "writeSaved" || notice.kind === "writeFailed" ? [notice] : [],
  );
  const answered = input.kind === "result" ? before.effects.get(input.ticket) : undefined;
  const results = input.kind === "result" && input.result.kind === "commitAnswered" ? input.result.results : [];
  const { sync } = made.state;
  // The failed write itself would be marked as failed there: only a newer one waits or is out.
  const isWrittenAgain = (path: LevelPath, operation: CommitOperation) =>
    operation.kind === "set" &&
    DataSync.pendingAt(sync, path).cells.get(operation.rowKey)?.get(operation.colId)?.state.status === "saving";
  const toTell =
    answered?.kind !== "commit"
      ? []
      : answered.operations.flatMap((operation, index) => {
          const isSaved = results[index]?.status === "saved";
          const isTold = isSaved || !isWrittenAgain(answered.path, operation);
          return isTold ? [{ kind: isSaved ? "writeSaved" : "writeFailed", operation }] : [];
        });
  const say = (events: readonly { readonly kind: string; readonly operation: CommitOperation }[]) =>
    events.map(({ kind, operation }) => `${kind} ${JSON.stringify(operation)}`).join(", ");
  if (say(told) !== say(toTell))
    broken.push(`the host is told [${say(told)}], and the answer calls for [${say(toTell)}].`);

  const failed = new Set(DataSync.failedWrites(sync).map(({ id }) => id));
  for (const { kind, writeId } of told) {
    if (failed.has(writeId) !== (kind === "writeFailed"))
      broken.push(
        `${kind} is told of write ${writeId}, which is ${failed.has(writeId) ? "" : "not "}among the failed ones.`,
      );
  }
  return broken;
}

type EditedCell = { readonly path: LevelPath; readonly rowKey: string; readonly colId: ColId; readonly value: unknown };

function isCellOf(edited: EditedCell | undefined, path: LevelPath, rowKey: string, colId: ColId): boolean {
  return edited?.path === path && edited.rowKey === rowKey && edited.colId === colId;
}

/** The cell of the edit that `made` ended, with what was typed, when that is to be written: it was not cancelled, and is not what the cell showed. */
function editToSave(before: GridState, input: GridInput, made: GridTransition): EditedCell | undefined {
  const edit = Cursor.editOf(before.cursor);
  const location = Cursor.locationOf(before.cursor);
  if (edit === null || location.at !== "cell" || Cursor.editOf(made.state.cursor)?.opened === edit.opened)
    return undefined;
  const command = input.kind === "command" ? input.command : undefined;
  if (command?.do === "cancelEdit" || command?.do === "dispose") return undefined;
  const given = command?.do === "commitEdit" ? command.value : undefined;
  if (given === undefined && edit.reported.kind !== "value") return undefined;
  const value = given ?? (edit.reported.kind === "value" ? edit.reported.value : undefined);
  if (Object.is(value, edit.startValue)) return undefined;
  const { rowId, colId } = location;
  return { path: RowId.levelPath(rowId), rowKey: RowId.rowKey(rowId), colId, value };
}

const MOVING_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Tab"];

/** Whether `input` is to end the edit open on the cursor's cell of `before` by itself, and not by taking the cell away. */
function isToEndEdit(before: GridState, input: GridInput): boolean {
  if (input.kind === "result") return false;
  const { command } = input;
  const location = Cursor.locationOf(before.cursor);
  const isElsewhere = (to: { readonly rowId: RowId; readonly colId?: ColId } | null) =>
    location.at !== "cell" || to?.rowId !== location.rowId || to.colId !== location.colId;
  switch (command.do) {
    case "commitEdit":
    case "cancelEdit":
    case "dispose":
      return true;
    case "press":
      return isElsewhere(command);
    case "moveCursor":
      return isElsewhere(command.to);
    case "openEdit":
      return command.at !== undefined && isElsewhere(command.at);
    case "pressKey": {
      // Shift is for selection but with Tab, and Alt for the column menu. The generated keys have no other chord that means nothing.
      const isMove =
        MOVING_KEYS.includes(command.key) && !command.hasAlt && (!command.hasShift || command.key === "Tab");
      return isMove && (command.pressedOn !== "editor" || command.key === "Tab");
    }
    default:
      return false;
  }
}

/** The laws Edit and Parse. That a refused command keeps the edit follows from its giving back the state it was given. */
function brokenEdits(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const edit = Cursor.editOf(before.cursor);
  const location = Cursor.locationOf(before.cursor);
  const refusal = made.reply.ok ? undefined : made.reply.refusal.why;
  if (refusal === "editUnparsed" && edit?.reported.kind !== "unparsed")
    return ["Parse: a command is refused for text that cannot be parsed, and no editor holds any."];
  if (refusal !== undefined || edit === null || location.at !== "cell") return [];

  const broken: string[] = [];
  const { editId } = edit.opened;
  const isToEnd = isToEndEdit(before, input);
  const hasEnded = Cursor.editOf(made.state.cursor)?.opened !== edit.opened;
  const path = RowId.levelPath(location.rowId);
  const rows = made.state.rowsByLevel.get(path);
  const node = rows && ListedRows.nodeById(rows, location.rowId);
  const cursorAfter = Cursor.locationOf(made.state.cursor);
  const hasCell =
    node !== undefined &&
    capabilitiesFor(rowKindOf(node)).editing !== "none" &&
    cursorAfter.at === "cell" &&
    Cursor.locationEquals(cursorAfter, location);
  if (isToEnd && !hasEnded) broken.push(`Edit: edit ${editId} is open still, and the command was to end it.`);
  if (!isToEnd && hasEnded && hasCell) broken.push(`Edit: edit ${editId} ended, and nothing was to end it.`);

  const isCancelled = input.kind === "command" && ["cancelEdit", "dispose"].includes(input.command.do);
  if (edit.reported.kind === "unparsed" && isToEnd && !isCancelled)
    broken.push(`Parse: edit ${editId} held text that cannot be parsed, and the command was let through.`);

  // What was typed is the newest write of the cell, and with nothing to save the cell has the write it had.
  const saved = editToSave(before, input, made);
  const writeIn = (state: GridState) =>
    DataSync.pendingAt(state.sync, path).cells.get(RowId.rowKey(location.rowId))?.get(location.colId);
  if (saved && !Object.is(writeIn(made.state)?.value, saved.value))
    broken.push(`Edit: edit ${editId} ended, and ${JSON.stringify(saved.value)}, typed in it, is not written.`);
  if (!saved && hasEnded && made.state.life === "live" && writeIn(made.state)?.writeId !== writeIn(before)?.writeId)
    broken.push(`Edit: edit ${editId} ended with nothing to save, and its cell has another write.`);
  return broken;
}

/**
 * Cell editability, for every cell of `state`: a cell that is shown as `isEditable` lets `openEdit` through, and
 * another refuses it. The one is refused only for what is not about the cell itself: its level is hidden, or the open
 * edit holds text that cannot be parsed.
 */
export function brokenCellEditability(state: GridState): readonly string[] {
  return allTopics(state).flatMap((topic) => {
    if (topic.kind !== "cell") return [];
    const { rowId, colId } = topic;
    const isEditable = select(state, topics.cell(rowId, colId))?.isEditable;
    const command = { do: "openEdit", at: { rowId, colId }, start: { kind: "enter" } } as const;
    const { reply } = transition(state, { kind: "command", command });
    const isLetThrough = reply.ok || ["levelHidden", "editUnparsed"].includes(reply.refusal.why);
    return (isEditable ? isLetThrough : !reply.ok)
      ? []
      : [
          `Cell editability: ${JSON.stringify(topic)} shows ${isEditable}, and its openEdit is ${JSON.stringify(reply)}.`,
        ];
  });
}

/** How many topics and sets of topics `invalidation` names. */
export function countOf(invalidation: Invalidation): number {
  let count = 0;
  Invalidation.forEachPath(invalidation, () => count++);
  return count;
}
