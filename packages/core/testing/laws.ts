// What must hold after every transition, in one place, for every property test
// to call. `brokenLaws` is to a transition what `brokenRules` is to a state: it
// says which of the proposal's laws the transition broke, each by its number.
//
// The laws it checks here are 5 (late results do nothing), 6 (topics are
// complete) and 7 (valid), that a refused command changed nothing, Promises:
// each waits for exactly one level, which has a fetch out, or for one save, until
// it ends, ends once, and ends when a fetch of that level or that save is
// answered; Events: the
// host is told of the cursor once, exactly when it is somewhere else; and Focus:
// a result never takes keyboard focus, for the cursor or for an editor, but for the row of a `focusRow`. Only a command, the user's or the
// host's, may move focus; a fetch that answers late must not take it from
// wherever the user is. Law 13: a write that failed waits for the user, and
// leaves the failed writes only by a retry, a cancel, a newer write to its cell,
// a remove of its row or the end of the grid. Level end: what is asked of the data source for a level
// ends with it, and its writes do not: of its new rows, one in which something was
// typed is sent, and one in which nothing was is dropped. Row ids: a cursor on a
// new row is on the same row when it is saved, under its new id, or on the next row
// when the data source leaves the saved row out. Cursor: a result leaves the cursor
// on its row for as long as the level has it, and a fetch does not take away a row
// that can be edited from under it, unless it is for another query or page. Writes: a
// commit stays out until it is answered or the grid ends, though its level closes, and the host is then told
// once how each of its writes ended. Edit: an open edit ends by what the user or
// the host does that is to end it, or with its cell, and what was typed is then
// written, unless it was cancelled. Query: the query or the page that a level has
// already changes nothing. Parse: text that cannot be parsed keeps its
// edit open, whatever would save it. The others are checked by the tests that
// drive a session or the shell. Like `brokenRules`, it never throws on a
// transition that breaks a law: it says which.
//
// Law 6 reads every topic at the state before and after, and asks
// `isTopicCovered`, the rule the shell's store follows stated apart from it, of each topic whose
// view differs. Views are compared as the store compares them, with
// `shallowEquals`: one that compares equal wakes nobody.

import {
  transition,
  type GridCommand,
  type GridInput,
  type GridState,
  type GridTransition,
} from "../src/core/transition";
import { Cursor } from "../src/core/cursor";
import { DataSync } from "../src/core/data-sync";
import type { GridEffect } from "../src/core/effects";
import { ListedRows } from "../src/core/listed-rows";
import { OpenLevels } from "../src/core/open-levels";
import {
  canHoldCursor,
  capabilitiesFor,
  RowId,
  type ColId,
  type CommitOperation,
  type LevelPath,
  type PromiseId,
  type RowKey,
  type WriteOperation,
} from "../src/core/shared";
import { Invalidation, select, topics, type Topic } from "../src/selectors";
import { shallowEquals } from "../src/shell/store/snapshot-store";
import { isTopicCovered } from "./covers";
import { brokenRules } from "./valid";

/** Every topic of `state` that can be read: the grid, the open levels, the cursor, the failed writes, the range, the selected rows and their count, and each open level with its own count and each of its rows, listed or hidden, and their cells. */
export function allTopics(state: GridState): readonly Topic[] {
  const found: Topic[] = [
    topics.grid(),
    topics.openLevels(),
    topics.cursor(),
    topics.failedWrites(),
    topics.cellRange(),
    topics.selectedRows(),
    topics.selectedRowCount(null),
  ];
  for (const path of OpenLevels.paths(state.openLevels)) {
    found.push(topics.level(path), topics.rowSequence(path), topics.listedRows(path), topics.selectedRowCount(path));
    const rows = state.rowsByLevel.get(path);
    if (!rows) continue; // Law 7 names an open level with no listed rows.
    const colIds = OpenLevels.columnsOf(state.openLevels, path).map((column) => column.id);
    const every = ListedRows.listEveryLoadedRow(rows);
    for (const { id, values } of ListedRows.between(every, 0, ListedRows.count(every))) {
      found.push(topics.row(id), topics.rowValues(id));
      for (const colId of new Set([...Object.keys(values), ...colIds])) found.push(topics.cell(id, colId));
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
    const invalidatedCount = countOf(made.invalidation);
    if (invalidatedCount > 0) broken.push(`Law 5: ${ticket} invalidated ${invalidatedCount} topics.`);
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
    if (!shallowEquals(select(before, topic), select(made.state, topic)) && !isTopicCovered(made.invalidation, topic)) {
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

  // Focus: a result makes no `dom` notice that takes focus, unless it brought the row that a `focusRow` waited for.
  const hasFoundRow = made.notices.some((notice) => notice.kind === "promiseEnded" && notice.outcome === "found");
  if (input.kind === "result" && !hasFoundRow) {
    const focusNoticeCount = made.notices.filter(
      (notice) =>
        notice.kind === "dom" && ["focusCursor", "focusCellEditor", "focusPager"].includes(notice.request.kind),
    ).length;
    if (focusNoticeCount > 0)
      broken.push(`Focus: a result for ticket ${input.ticket} made ${focusNoticeCount} dom notices that take focus.`);
  }

  broken.push(...lostFailedWrites(before, input, made).map((each) => `Law 13: ${each}`));
  broken.push(...brokenLevelEnds(before, input, made).map((each) => `Level end: ${each}`));
  broken.push(...brokenWrites(before, input, made).map((each) => `Writes: ${each}`));

  broken.push(...brokenRowIds(before, input, made).map((each) => `Row ids: ${each}`));

  broken.push(...brokenCursorRows(before, input, made).map((each) => `Cursor: ${each}`));

  broken.push(...brokenEdits(before, input, made));

  broken.push(...brokenQueries(before, input, made).map((each) => `Query: ${each}`));

  // Law 7: the state it made is valid.
  for (const rule of brokenRules(made.state)) broken.push(`Law 7: ${rule}`);

  return broken;
}

/** The keys of the new rows of the level at `path`, those that wait or are out to be saved among them. */
function draftKeysAt(state: GridState, path: LevelPath): readonly RowKey[] {
  return DataSync.pendingAt(state.sync, path).drafts.map(({ rowKey }) => rowKey);
}

/** When the save of the new row that the cursor is on is answered, the cursor is on the row the data source gave, in the column it was in. If the level does not list that row, as when a filter leaves it out, the cursor is on the nearest row that stood below the new one and is still there: the entry row is below them all. */
function brokenRowIds(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const from = Cursor.locationOf(before.cursor);
  if (from.at === "none" || input.kind !== "result" || input.result.kind !== "commitAnswered") return [];
  const path = RowId.levelPath(from.rowId);
  const rowKey = RowId.rowKey(from.rowId);
  if (!draftKeysAt(before, path).includes(rowKey) || draftKeysAt(made.state, path).includes(rowKey)) return [];
  const sentWrites = before.sync.writes.filter(({ state }) => state.status === "sent");
  const result = input.result.results[sentWrites.findIndex(({ operation }) => operation.rowKey === rowKey)];
  const node = result?.kind === "saved" ? result.value?.node : undefined;
  if (!node) return [`the new row "${rowKey}" went, and no answer has the row it became.`];
  const savedRowId = RowId.createForEntity(path, node.rowKey);
  const [rowsBefore, rowsAfter] = [before, made.state].map((state) => state.rowsByLevel.get(path));
  if (!rowsBefore || !rowsAfter) return []; // Law 7 names an open level with no listed rows.
  const position = ListedRows.positionOf(rowsBefore, from.rowId);
  const rowBelow = ListedRows.between(rowsBefore, position + 1, ListedRows.count(rowsBefore)).find(
    ({ id }) => ListedRows.byId(rowsAfter, id) !== undefined,
  );
  const isListed = ListedRows.byId(rowsAfter, savedRowId) !== undefined;
  const wanted = JSON.stringify({ ...from, rowId: isListed ? savedRowId : rowBelow?.id });
  const found = JSON.stringify(Cursor.locationOf(made.state.cursor));
  return found === wanted ? [] : [`the row of the cursor was saved, which is then at ${found} and not ${wanted}.`];
}

/**
 * An answer takes the cursor off its row only when the row goes, or becomes one that cannot hold it, and not when a
 * collapsed row would hide it: that one is expanded. And no fetch makes the row go, nor a row above it on the way to the
 * root, while a cell of it can be edited: the user may be typing in it. A fetch for another query or page than its level
 * shows does, unless an editor is open on the row.
 */
function brokenCursorRows(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const from = Cursor.locationOf(before.cursor);
  if (from.at === "none" || input.kind !== "result") return [];
  const path = RowId.levelPath(from.rowId);
  const hasEditableCell = OpenLevels.columnsOf(before.openLevels, path).some(
    ({ id }) => select(before, topics.cell(from.rowId, id))?.isEditable,
  );
  const fetched = before.effects.get(input.ticket);
  const isRowEdited = fetched?.kind === "fetch" && fetched.path === path && Cursor.editOf(before.cursor) !== null;
  const mayGo = fetched?.kind === "fetch" && isForOtherRows(before, fetched) && !isRowEdited;
  if (hasEditableCell && input.result.kind === "rowsFetched" && !mayGo) {
    for (let rowId: RowId | null = from.rowId; rowId !== null; rowId = RowId.masterOf(RowId.levelPath(rowId))) {
      const rowsAfter = made.state.rowsByLevel.get(RowId.levelPath(rowId));
      // One that came back as another kind may hold no cursor, or no levels: then those under it went with it.
      if (rowsAfter && !ListedRows.byKey(rowsAfter, RowId.rowKey(rowId)))
        return [`a fetch took away row "${RowId.rowKey(rowId)}", which the cursor was on or under.`];
    }
  }
  const rows = made.state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, from.rowId);
  if (!row || !canHoldCursor(row.kind, from.at) || Cursor.locationEquals(Cursor.locationOf(made.state.cursor), from))
    return [];
  return [`an answer took the cursor off row "${RowId.rowKey(from.rowId)}", which its level has still.`];
}

/** Whether `fetch` asks for another query or page than the rows that its level shows are of. */
function isForOtherRows(before: GridState, fetch: Extract<GridEffect, { kind: "fetch" }>): boolean {
  const rows = before.rowsByLevel.get(fetch.path);
  if (!rows || !ListedRows.isLoaded(rows)) return false;
  const page = ListedRows.page(rows);
  return (
    JSON.stringify(ListedRows.query(rows)) !== JSON.stringify(fetch.query) ||
    (page !== null && page.number !== fetch.page.number)
  );
}

/** The promises that wait for a save: those that would end with the grid and wait for no level. */
function heldWritePromises(state: GridState): readonly PromiseId[] {
  const ofLevels = OpenLevels.paths(state.openLevels).flatMap((path) =>
    DataSync.close(state.sync, path).changes.flatMap((change) =>
      change.kind === "promiseEnded" ? [change.promiseId] : [],
    ),
  );
  const { changes } = DataSync.dispose(state.sync);
  return changes.flatMap((change) =>
    change.kind === "promiseEnded" && !ofLevels.includes(change.promiseId) ? [change.promiseId] : [],
  );
}

/** The promise of the `focusRow` that waits for rows, if one does. */
function waitingMovePromises({ cursor }: GridState): readonly PromiseId[] {
  const move = Cursor.waitingMoveOf(cursor);
  return move === null ? [] : [move.promiseId];
}

/**
 * The promises that wait for the levels of `state`, each as often as it waits, with the level: those that would end if
 * it closed. One that waits with no fetch out for its level is not held, since no answer would end it.
 */
function heldFetchPromises(state: GridState): readonly { readonly promiseId: PromiseId; readonly path: LevelPath }[] {
  return OpenLevels.paths(state.openLevels).flatMap((path) => {
    if (!DataSync.fetchOut(state.sync, path)) return [];
    const { changes } = DataSync.close(state.sync, path);
    return changes.flatMap((change) => (change.kind === "promiseEnded" ? [{ promiseId: change.promiseId, path }] : []));
  });
}

/**
 * Of the promises held before and those made now, each is held for one level,
 * one save or the `focusRow` that waits after, or ended now, and nothing else is either. Kept by every transition of
 * a session, this says that every promise made waits for exactly one level or save or
 * has ended exactly once: a new id is one never given before. And an answer ends
 * every promise that waits for its level, also when another fetch must follow.
 */
function brokenPromises(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const broken: string[] = [];
  const heldBefore = heldFetchPromises(before);
  const heldAfter = heldFetchPromises(made.state);
  const ended = made.notices.filter((notice) => notice.kind === "promiseEnded");
  const { promiseId, promiseIds = [] } = made.reply.ok ? made.reply : {};
  const madeIds = promiseId === undefined ? promiseIds : [promiseId, ...promiseIds];

  const asked = countOfPromisesAsked(before, input, made);
  if (madeIds.length !== asked) broken.push(`the reply gives ${madeIds.length} to a command that asks for ${asked}.`);
  if (madeIds.some((each) => each < before.nextPromiseId))
    broken.push(`${madeIds.join()} are made, and may have been made before.`);
  if (made.state.nextPromiseId < Math.max(before.nextPromiseId, ...madeIds.map((each) => each + 1)))
    broken.push(`the next promise id, ${made.state.nextPromiseId}, may have been given already.`);

  const writesBefore = heldWritePromises(before);
  const due = [
    ...heldBefore.map((each) => each.promiseId),
    ...writesBefore,
    ...waitingMovePromises(before),
    ...madeIds,
  ];
  const found = [
    ...heldAfter.map((each) => each.promiseId),
    ...heldWritePromises(made.state),
    ...waitingMovePromises(made.state),
    ...ended.map((each) => each.promiseId),
  ];
  for (const each of new Set([...due, ...found])) {
    const count = found.filter((other) => other === each).length;
    if (!due.includes(each)) broken.push(`${each} is held or ends, and was neither held before nor made now.`);
    else if (count !== 1) broken.push(`${each} is held or ends ${count} times after the transition, not once.`);
  }

  broken.push(...wrongWriteOutcomes(before, input, made));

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
      (outcome !== "disposed" || DataSync.loadAt(made.state.sync, path) !== undefined)
    ) {
      broken.push(
        `${heldId} ends "${outcome}", and its fetch was not answered${outcome === "disposed" ? " nor its level closed" : ""}.`,
      );
    }
  }
  return broken;
}

/** Whether the level of `command` asks for the query or the page that it names already. */
function isUnchanged(before: GridState, command: Extract<GridCommand, { do: "setQuery" | "setPage" }>): boolean {
  if (!OpenLevels.isOpen(before.openLevels, command.path)) return false;
  return command.do === "setQuery"
    ? JSON.stringify(command.query) === JSON.stringify(OpenLevels.queryOf(before.openLevels, command.path))
    : command.page.number === OpenLevels.pageOf(before.openLevels, command.path).number;
}

/** Query. A command that names the query or the page that the level has does nothing and says so, and no other reply does. */
function brokenQueries(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  if (!made.reply.ok) return [];
  const command = input.kind === "command" ? input.command : undefined;
  const isToDoNothing = (command?.do === "setQuery" || command?.do === "setPage") && isUnchanged(before, command);
  if ((made.reply.settled === "unchanged") !== isToDoNothing)
    return [`the reply says settled: ${made.reply.settled}, and the level ${isToDoNothing ? "has" : "has not"} that.`];
  return isToDoNothing && made.state !== before ? ["a query or a page that the level has changed the state."] : [];
}

/** How many promises the command `input` asks for: one for a fetch, a submit or a `focusRow`, and one for each row to remove. */
function countOfPromisesAsked(before: GridState, input: GridInput, made: GridTransition): number {
  if (input.kind === "result" || !made.reply.ok) return 0;
  const { command } = input;
  if (command.do === "removeRows") return new Set(command.rowKeys).size;
  if (command.do === "setQuery" || command.do === "setPage") return isUnchanged(before, command) ? 0 : 1;
  return command.do === "refetchImmediate" || command.do === "submitDraft" || command.do === "focusRow" ? 1 : 0;
}

/**
 * A promise that waits for a save ends with its first answer, as that says, and
 * else only when its write is taken back, `"cancelled"`, or the grid ends. A remove
 * of a new row that was never sent has ended so before the caller can await it. A
 * write that failed holds none, since nothing would end it.
 */
function wrongWriteOutcomes(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  const broken: string[] = [];
  const held = heldWritePromises(before);
  const promiseIds = (made.reply.ok && made.reply.promiseIds) || [];
  const command = input.kind === "command" ? input.command : undefined;
  const results = input.kind === "result" && input.result.kind === "commitAnswered" ? input.result.results : [];
  const allowedOutcomes: readonly string[] =
    command === undefined
      ? results.map(({ kind }) => kind)
      : command.do === "dispose"
        ? ["disposed"]
        : command.do === "cancelWrite" || command.do === "removeRows"
          ? ["cancelled"]
          : [];
  const ended = made.notices.filter((notice) => notice.kind === "promiseEnded");
  for (const { promiseId, outcome } of ended) {
    if ((held.includes(promiseId) || promiseIds.includes(promiseId)) && !allowedOutcomes.includes(outcome))
      broken.push(`${promiseId}, of a save, ends "${outcome}", and nothing calls for that.`);
  }
  if (command?.do === "removeRows") {
    const newRowKeys = draftKeysAt(before, command.path);
    // The entry row's edit was cancelled, so no new row is made of it here.
    const rowKeys = [...new Set(command.rowKeys)];
    promiseIds.forEach((promiseId, index) => {
      const hasEnded = ended.some((each) => each.promiseId === promiseId);
      if (hasEnded !== newRowKeys.includes(rowKeys[index]!))
        broken.push(`${promiseId}, of the remove of row "${rowKeys[index]}", ${hasEnded ? "has" : "has not"} ended.`);
    });
  }
  for (const { path, id } of DataSync.failedWrites(made.state.sync)) {
    if (DataSync.cancelWrite(made.state.sync, path, id).changes.length > 0)
      broken.push(`write ${id} failed, and a promise waits for it still.`);
  }
  return broken;
}

/** Law 13. A retried write is still held, to be saved, and a cancelled one is not. A refused command takes nothing out. */
function lostFailedWrites(before: GridState, input: GridInput, made: GridTransition): readonly string[] {
  if (made.state.life === "disposed") return [];
  const failedAfter = new Set(DataSync.failedWrites(made.state.sync).map(({ id }) => id));
  const command = input.kind === "command" && made.reply.ok ? input.command : undefined;
  return DataSync.failedWrites(before.sync).flatMap(({ id, path, operation }) => {
    if (failedAfter.has(id)) return [];
    // A newer write to its cell may end it, whoever made that write.
    if (operation.kind === "set") {
      const pending = DataSync.pendingAt(made.state.sync, path).cells.get(operation.rowKey)?.get(operation.colId);
      if (pending !== undefined && pending.writeId !== id) return [];
    }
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
      case "submitDraft":
        return operation.kind === "insert" && command.path === path && command.rowKey === operation.rowKey && isHeld
          ? []
          : [`write ${id} had failed, and a submit of row "${command.rowKey}" ${isHeld ? "retried" : "dropped"} it.`];
      case "removeRows":
        return command.path === path && command.rowKeys.includes(operation.rowKey) && !isHeld
          ? []
          : [`write ${id} had failed, and a remove of other rows ended that.`];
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
      if (DataSync.loadAt(sync, path) !== undefined) broken.push(`data sync still holds the load of ${path}.`);
      for (const [rowKey, cells] of DataSync.pendingAt(before.sync, path).cells) {
        for (const [colId, { writeId }] of cells) {
          if (!DataSync.writeAt(sync, path, writeId) && !isCellOf(saved, path, rowKey, colId))
            broken.push(`write ${writeId}, to ${colId} of row "${rowKey}" of ${path}, went with it.`);
        }
      }
      for (const [rowKey, { writeId }] of DataSync.pendingAt(before.sync, path).removes) {
        if (!DataSync.writeAt(sync, path, writeId))
          broken.push(`the remove of row "${rowKey}" of ${path} went with it.`);
      }
      const draftsAfter = new Map(DataSync.pendingAt(sync, path).drafts.map(({ rowKey, state }) => [rowKey, state]));
      for (const { rowKey, state } of DataSync.pendingAt(before.sync, path).drafts) {
        const isTouched =
          (saved?.path === path && saved.rowKey === rowKey) ||
          DataSync.leaveDraft(before.sync, path, rowKey).sync !== before.sync;
        const wanted = state.status !== "editing" ? state.status : isTouched ? "saving" : undefined;
        const found = draftsAfter.get(rowKey)?.status;
        if (found !== wanted)
          broken.push(
            `the new row "${rowKey}" of ${path} is ${found ?? "gone"} after it, and not ${wanted ?? "gone"}.`,
          );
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
  // The failed write itself would be marked as failed there: only a newer one waits or is out. A remove of its row that was asked for after it counts as one.
  const isWrittenAgain = (path: LevelPath, operation: CommitOperation) => {
    if (operation.kind !== "set") return false;
    const { cells, removes } = DataSync.pendingAt(sync, path);
    if (cells.get(operation.rowKey)?.get(operation.colId)?.state.status === "saving") return true;
    const { writeId = Infinity } =
      DataSync.pendingAt(before.sync, path).cells.get(operation.rowKey)?.get(operation.colId) ?? {};
    return (removes.get(operation.rowKey)?.writeId ?? 0) > writeId;
  };
  const toTell =
    answered?.kind !== "commit"
      ? []
      : answered.operations.flatMap((operation, index) => {
          const isSaved = results[index]?.kind === "saved";
          const isTold = isSaved || !isWrittenAgain(answered.path, operation);
          return isTold ? [{ kind: isSaved ? "writeSaved" : "writeFailed", operation }] : [];
        });
  const say = (events: readonly { readonly kind: string; readonly operation: CommitOperation | WriteOperation }[]) =>
    events.map(({ kind, operation }) => `${kind} ${JSON.stringify(removeGridKey(operation))}`).join(", ");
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

/** `operation` as the data source is sent it: the host is told of a new row with the key that the grid gave it as well. */
function removeGridKey(operation: CommitOperation | WriteOperation) {
  return operation.kind === "insert" ? { kind: operation.kind, values: operation.values } : operation;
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
  if (endOfEditBy(before, input) === "cancel") return undefined;
  const command = input.kind === "command" ? input.command : undefined;
  const given = command?.do === "commitEdit" ? command.value : undefined;
  if (given === undefined && edit.reported.kind !== "value") return undefined;
  const value = given ?? (edit.reported.kind === "value" ? edit.reported.value : undefined);
  if (Object.is(value, edit.startValue)) return undefined;
  const { rowId, colId } = location;
  return { path: RowId.levelPath(rowId), rowKey: RowId.rowKey(rowId), colId, value };
}

const MOVING_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Tab"];

/** How `input` is to end the edit open on the cursor's cell of `before` by itself, and not by taking the cell away, or "keep" when it is not to. */
function endOfEditBy(before: GridState, input: GridInput): "commit" | "cancel" | "keep" {
  if (input.kind === "result") return "keep";
  const { command } = input;
  const location = Cursor.locationOf(before.cursor);
  const isElsewhere = (to: { readonly rowId: RowId; readonly colId?: ColId } | null) =>
    location.at !== "cell" || to?.rowId !== location.rowId || to.colId !== location.colId;
  const isOwnRow = (path: LevelPath, rowKey: RowKey) =>
    location.at === "cell" && location.rowId === RowId.createForEntity(path, rowKey);
  const commitIf = (isCommitted: boolean) => (isCommitted ? "commit" : "keep");
  switch (command.do) {
    case "commitEdit":
    case "activateRow":
    case "focusRow":
    case "pressRow":
      return "commit";
    case "cancelEdit":
    case "dispose":
      return "cancel";
    case "press":
    case "extendRange":
      return commitIf(isElsewhere(command));
    case "moveCursor":
      return commitIf(isElsewhere(command.to));
    case "openEdit":
      return commitIf(command.at !== undefined && isElsewhere(command.at));
    case "setQuery":
    case "setPage": {
      const isInLevel = location.at === "cell" && RowId.levelPath(location.rowId) === command.path;
      return commitIf(isInLevel && !isUnchanged(before, command));
    }
    case "submitDraft":
      return commitIf(isOwnRow(command.path, command.rowKey));
    case "removeRows":
      return command.rowKeys.some((rowKey) => isOwnRow(command.path, rowKey)) ? "cancel" : "keep";
    // A failed save of the edit's own row: sent again, it is a submit or a remove, and a new row that is taken back goes.
    case "retryWrite":
    case "cancelWrite": {
      const operation = DataSync.failedWrites(before.sync).find(
        ({ id, path }) => id === command.writeId && path === command.path,
      )?.operation;
      const isSentAgain = command.do === "retryWrite";
      if (operation?.kind === "insert" && isOwnRow(command.path, operation.rowKey))
        return isSentAgain ? "commit" : "cancel";
      return isSentAgain && operation?.kind === "remove" && isOwnRow(command.path, operation.rowKey)
        ? "cancel"
        : "keep";
    }
    case "pressKey": {
      // With Shift a key moves the end of the range, and Alt is for the column menu. The generated keys have no other chord that means nothing.
      const isMove = MOVING_KEYS.includes(command.key) && !command.hasAlt;
      return commitIf(isMove && (command.pressedOn !== "editor" || command.key === "Tab"));
    }
    default:
      return "keep";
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
  const end = endOfEditBy(before, input);
  const isToEnd = end !== "keep";
  const hasEnded = Cursor.editOf(made.state.cursor)?.opened !== edit.opened;
  const path = RowId.levelPath(location.rowId);
  const rows = made.state.rowsByLevel.get(path);
  const row = rows && ListedRows.byId(rows, location.rowId);
  const cursorAfter = Cursor.locationOf(made.state.cursor);
  const canColumnEdit = OpenLevels.columnOf(made.state.openLevels, path, location.colId)?.edit?.canEdit;
  const hasCell =
    row !== undefined &&
    capabilitiesFor(row.kind).editing !== "none" &&
    (canColumnEdit === undefined || canColumnEdit(row)) &&
    cursorAfter.at === "cell" &&
    Cursor.locationEquals(cursorAfter, location);
  if (isToEnd && !hasEnded) broken.push(`Edit: edit ${editId} is open still, and the command was to end it.`);
  if (!isToEnd && hasEnded && hasCell) broken.push(`Edit: edit ${editId} ended, and nothing was to end it.`);

  if (edit.reported.kind === "unparsed" && end === "commit")
    broken.push(`Parse: edit ${editId} held text that cannot be parsed, and the command was let through.`);

  // What was typed is the newest write of the cell, or in the new row that has the cell, and with nothing to save the
  // cell has the write it had. A row that is removed, or whose level ended, may not.
  const saved = editToSave(before, input, made);
  const writeIn = (state: GridState) => {
    const { cells, drafts } = DataSync.pendingAt(state.sync, path);
    const rowKey = RowId.rowKey(location.rowId);
    const draft = drafts.find((each) => each.rowKey === rowKey);
    return draft
      ? { writeId: draft.writeId, value: draft.values[location.colId] }
      : cells.get(rowKey)?.get(location.colId);
  };
  if (saved && !Object.is(writeIn(made.state)?.value, saved.value))
    broken.push(`Edit: edit ${editId} ended, and ${JSON.stringify(saved.value)}, typed in it, is not written.`);
  if (!saved && hasEnded && hasCell && writeIn(made.state)?.writeId !== writeIn(before)?.writeId)
    broken.push(`Edit: edit ${editId} ended with nothing to save, and its cell has another write.`);
  return broken;
}

/**
 * Cell editability, for every cell of `state`: a cell that is shown as `isEditable` lets `openEdit` through, and
 * another refuses it. The one is refused only for what is not about the cell itself: its level or its row is hidden, or
 * the open edit holds text that cannot be parsed.
 */
export function brokenCellEditability(state: GridState): readonly string[] {
  return allTopics(state).flatMap((topic) => {
    if (topic.kind !== "cell") return [];
    const { rowId, colId } = topic;
    const isEditable = select(state, topics.cell(rowId, colId))?.isEditable;
    const command = { do: "openEdit", at: { rowId, colId }, start: { kind: "enter" } } as const;
    const { reply } = transition(state, { kind: "command", command });
    const isLetThrough = reply.ok || ["levelHidden", "rowHidden", "editUnparsed"].includes(reply.refusal.why);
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
  Invalidation.forEachTopicPath(invalidation, () => count++);
  return count;
}
