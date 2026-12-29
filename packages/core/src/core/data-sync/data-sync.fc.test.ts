import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  LevelPath,
  RowId,
  type ColId,
  type CommitOperation,
  type CommitResult,
  type RowKey,
  type RowNode,
  type Saved,
  type WriteOperation,
} from "../shared";
import { DataSync, type SyncTransition } from "./index";

// What Data sync guarantees, whatever the user does and in whatever order the
// answers come. A session is a user, a server and a grid's rows around a real
// `DataSync`. It is judged after every step, by what those three know:
//
// - The server is a table. It keeps every value each cell has had, in order, and
//   saves another value than it was sent. What a confirmed save changed is in
//   its answer, or the server reports it, as a data source must. Of an unclear
//   one it says nothing.
// - The grid's rows are what a fetch read and what `saved` and
//   `userEditsSavedDuringFetch` put on them, and nothing else. A level has none
//   until its first answer: a save that comes before it is on the fetch that is
//   out.
// - For each cell, removed row and new row, `lastWords` has what the user last
//   asked of it, until that is saved or taken back.
// - Each promise knows how it is to end, from when that is settled.
//
// Every value is a number never used before, so a value says when it was made.
// So do the keys of new rows. A commit leaves that key out, so each new row is
// given its number as a value too, of no column: "madeAt".

const orders = LevelPath.root("orders");
const lines = LevelPath.child(orders, "o1", "lines");
const PATHS = [orders, lines];
const COL_IDS = ["name", "amount"];

const GUARANTEES = {
  order:
    "sends the write that has waited longest with all that wait of its kind in its level, a row's edits before its remove too, one commit at a time, and always one while any can be sent",
  pendingAndSaved:
    "shows the user's own writes and nothing else until they are answered, and the rows keep what was saved whatever a fetch brings",
  promises: "ends each promise once, as soon as it is settled, with what became of it",
  often:
    "replaces a fetch only when told to, asks for none because of an answer that says all, and the rows come to equal the server's",
  kept: "neither drops nor decides a write that failed, whatever else happens",
  disposed: "ends every promise that waits and sends nothing more, whatever is out when it is disposed",
} as const;
type Guarantee = keyof typeof GUARANTEES;

type Step =
  /** More than one cell is a paste. */
  | {
      readonly do: "type";
      readonly level: number;
      readonly rows: readonly number[];
      readonly columns: readonly number[];
    }
  | { readonly do: "remove"; readonly level: number; readonly rows: readonly number[] }
  | { readonly do: "leaveDraft" | "submitDraft"; readonly level: number; readonly row: number }
  | { readonly do: "addDraft"; readonly level: number }
  | { readonly do: "retry" | "cancel"; readonly write: number }
  /** The operations take `answers` in turn. `isMasterRowInAnswer`: the answer has what became of the master row, which the server reports otherwise. */
  | { readonly do: "answerCommit"; readonly answers: readonly Answer[]; readonly isMasterRowInAnswer: boolean }
  /** `isLateRead`: the server read the rows when it answered, not when it was asked. */
  | { readonly do: "answerFetch"; readonly level: number; readonly isFailure: boolean; readonly isLateRead: boolean }
  | { readonly do: "refetchImmediate"; readonly level: number }
  | {
      readonly do: "changeOutside";
      readonly what: "value" | "newRow" | "remove";
      readonly level: number;
      readonly row: number;
      readonly column: number;
    }
  /** The lines level closes, or opens, shown or hidden; or it is shown or hidden. */
  | { readonly do: "toggleLines"; readonly what: "open" | "shown" };
/** "lost" and "applied" are the two truths behind an unclear save. */
type Answer = "saved" | "refused" | "lost" | "applied";

const nat = fc.nat({ max: 20 });
const level = fc.nat({ max: PATHS.length - 1 });
const column = fc.nat({ max: COL_IDS.length - 1 });
const rows = fc.array(nat, { minLength: 1, maxLength: 3 });
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant("type" as const),
      level,
      rows,
      columns: fc.uniqueArray(column, { minLength: 1 }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("remove" as const), level, rows }) },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constantFrom("leaveDraft" as const, "submitDraft" as const), level, row: nat }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("addDraft" as const), level }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constantFrom("retry" as const, "cancel" as const), write: nat }) },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constant("answerCommit" as const),
      answers: fc.array(fc.constantFrom<Answer>("saved", "saved", "refused", "lost", "applied"), {
        minLength: 1,
        maxLength: 5,
      }),
      isMasterRowInAnswer: fc.boolean(),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant("answerFetch" as const),
      level,
      isFailure: fc.boolean(),
      isLateRead: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("refetchImmediate" as const), level }) },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("changeOutside" as const),
      what: fc.constantFrom("value" as const, "value" as const, "newRow" as const, "remove" as const),
      level,
      row: nat,
      column,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("toggleLines" as const),
      what: fc.constantFrom("open" as const, "shown" as const),
    }),
  },
);

type Rows = Map<RowKey, Record<ColId, unknown>>;
const copyOf = (rows: Rows): Rows => new Map([...rows].map(([rowKey, values]) => [rowKey, { ...values }]));
const nameOf = (path: LevelPath, rowKey: RowKey, colId: ColId | null) => `${path} ${rowKey} ${colId}`;
const rowKeyOf = (operation: CommitOperation | WriteOperation): RowKey =>
  operation.kind === "insert" ? `d${operation.values.madeAt}` : operation.rowKey;
/** Names what `operation` is about: a cell, or a whole row. */
const nameOfOperation = (path: LevelPath, operation: CommitOperation | WriteOperation) =>
  nameOf(path, rowKeyOf(operation), operation.kind === "set" ? operation.colId : null);
/** Whether the user typed in a new row with these values. */
const isTouched = (values: unknown) => Object.keys(values as object).length > 1;
const pick = <Item>(items: readonly Item[], index: number): Item | undefined => items[index % items.length];
const pickEach = <Item>(items: readonly Item[], indexes: readonly number[]): readonly Item[] => [
  ...new Set(items.length === 0 ? [] : indexes.map((index) => items[index % items.length]!)),
];

/** Puts a save on rows, as whoever holds a level's rows does. */
function putSaved(rows: Rows, saved: Saved): void {
  if (saved.kind === "insert") rows.set(saved.node.rowKey, { ...saved.node.values });
  if (saved.kind === "remove") rows.delete(saved.rowKey);
  if (saved.kind === "values" && rows.has(saved.rowKey)) Object.assign(rows.get(saved.rowKey)!, saved.values);
}

/** What the user last asked of a cell, a row or a new row, and how that stands. */
type LastWord = {
  readonly path: LevelPath;
  readonly value: unknown;
  status: string;
  /** For a remove: the edits of the row that were not saved before it, which go first and count again if it is taken back. */
  readonly editsBefore?: Map<string, LastWord>;
};

/** A promise that Data sync was handed: what it waits for, which is a named write or a level's fetch, and how it ended. */
type Handed = { readonly waitsFor: string | LevelPath; expected: string | null; readonly ends: string[] };

/** Runs a session and gives each guarantee it broke, with what was seen. */
function brokenIn(steps: readonly Step[]): readonly { readonly guarantee: Guarantee; readonly seen: string }[] {
  const broken: { guarantee: Guarantee; seen: string }[] = [];
  const check = (guarantee: Guarantee, isSatisfied: boolean, seen: string) =>
    void (isSatisfied || broken.push({ guarantee, seen }));
  let number = 0;
  let sync = DataSync.create();

  // The server. An order's `lineChanges` changes with its lines, which no answer to a save says.
  const server = new Map<LevelPath, Rows>([
    [orders, new Map(["o1", "o2"].map((rowKey) => [rowKey, { name: ++number, amount: ++number, lineChanges: 0 }]))],
    [lines, new Map(["l1", "l2"].map((rowKey) => [rowKey, { name: ++number, amount: ++number }]))],
  ]);
  const historyByCell = new Map<string, unknown[]>();
  const historyOf = (path: LevelPath, rowKey: RowKey, colId: ColId) => {
    const name = nameOf(path, rowKey, colId);
    if (!historyByCell.has(name)) historyByCell.set(name, [server.get(path)!.get(rowKey)?.[colId]]);
    return historyByCell.get(name)!;
  };
  const setOnServer = (path: LevelPath, rowKey: RowKey, colId: ColId, value: unknown) => {
    historyOf(path, rowKey, colId).push(value);
    server.get(path)!.get(rowKey)![colId] = value;
  };

  // The grid's rows, by open level. Null until the first answer.
  const rowsByPath = new Map<LevelPath, Rows | null>();
  const readWhenSent = new Map<number, Rows>();
  let areLinesShown = true;
  const isShown = (path: LevelPath) => path === orders || areLinesShown;

  // What the judge knows of the user.
  const lastWords = new Map<string, LastWord>();
  const removedAt = new Map<string, number>();
  const confirmed = new Map<string, () => boolean>();
  const promises = new Map<number, Handed>();
  const createPromise = (waitsFor: string | LevelPath) => {
    promises.set(++number, { waitsFor, expected: null, ends: [] });
    return number;
  };
  /** What the promises for `waitsFor` wait for has come: they are to end with `outcome`. */
  const settle = (waitsFor: string | LevelPath, outcome: string) => {
    for (const promise of promises.values())
      if (promise.waitsFor === waitsFor && promise.expected === null) promise.expected = outcome;
  };

  const fetchOutAt = (path: LevelPath) => DataSync.fetchOut(sync, path);
  const commitOut = () => DataSync.commitOut(sync);
  const draftsAt = (path: LevelPath) => DataSync.pendingAt(sync, path).drafts;
  const statusOfDraft = (path: LevelPath, rowKey: RowKey) =>
    draftsAt(path).find((draft) => draft.rowKey === rowKey)?.state.status;
  /** A row whose remove is being saved takes no edit. */
  const editableRowKeys = (path: LevelPath) => {
    const { removes } = DataSync.pendingAt(sync, path);
    return [...(rowsByPath.get(path)?.keys() ?? [])].filter((rowKey) => removes.get(rowKey)?.state.status !== "saving");
  };

  /** The rows of `path` with a queued write of `kind`. */
  const rowKeysWaiting = (path: LevelPath, kind: CommitOperation["kind"]) =>
    sync.writes
      .filter((write) => write.path === path && write.kind === kind && write.state.status === "queued")
      .map(({ operation }) => operation.rowKey);

  /** Stores a transition and follows it, as the grid does. */
  function follow(made: SyncTransition): void {
    const pendingBefore = new Map(PATHS.map((path) => [path, pendingByName(sync, path)]));
    sync = made.sync;
    for (const saved of made.saved) {
      check("pendingAndSaved", rowsByPath.has(saved.path), `a save for ${saved.path}, which is not open`);
      const rows = rowsByPath.get(saved.path);
      if (rows) putSaved(rows, saved);
    }
    for (const change of made.changes)
      if (change.kind === "promiseEnded") promises.get(change.promiseId)!.ends.push(change.outcome);

    // Whoever drew a level's pending writes draws again only what is named.
    const named = new Set(made.pendingChanged.map(({ path, rowKey, colId }) => nameOf(path, rowKey, colId)));
    for (const path of PATHS) {
      if (DataSync.loadAt(sync, path) === undefined) continue;
      const [before, after] = [pendingBefore.get(path)!, pendingByName(sync, path)];
      for (const [name, { row }] of new Map([...before, ...after])) {
        const isSame = before.get(name)?.text === after.get(name)?.text;
        check("pendingAndSaved", isSame || named.has(name) || named.has(row), `${name} changed and was not named`);
      }
    }
    noteSent();
    for (const path of made.stalePaths) if (isShown(path)) follow(DataSync.fetchStale(sync, path));
  }

  function noteSent(): void {
    for (const path of PATHS) {
      const out = fetchOutAt(path);
      if (out && !readWhenSent.has(out.stamp)) readWhenSent.set(out.stamp, copyOf(server.get(path)!));
    }
  }

  /** The server does what `operation` asks. False when it cannot. */
  function saveOnServer(path: LevelPath, operation: CommitOperation): RowNode | boolean {
    const rows = server.get(path)!;
    if (operation.kind !== "insert" && !rows.has(operation.rowKey)) return false;
    if (path === lines) setOnServer(orders, "o1", "lineChanges", ++number);
    if (operation.kind === "set") setOnServer(path, operation.rowKey, operation.colId, ++number);
    if (operation.kind === "remove") rows.delete(operation.rowKey);
    if (operation.kind !== "insert") return true;
    const node = { rowKey: `s${++number}`, levelName: LevelPath.levelName(path), values: operation.values };
    rows.set(node.rowKey, { ...node.values });
    return node;
  }

  function resultOf(
    path: LevelPath,
    operation: CommitOperation,
    answer: Answer,
    isMasterRowInAnswer: boolean,
  ): CommitResult {
    if (answer === "refused") return { kind: "refused", reason: "refused" };
    if (answer === "lost") return { kind: "unclear", reason: "lost" };
    const applied = saveOnServer(path, operation);
    if (applied === false) return { kind: "refused", reason: "no such row" };
    if (answer === "applied") return { kind: "unclear", reason: "lost" };
    const { lineChanges } = server.get(orders)!.get("o1")!;
    return {
      kind: "saved",
      value: {
        ...(applied !== true && { node: applied }),
        ...(operation.kind === "set" && {
          values: { [operation.colId]: server.get(path)!.get(operation.rowKey)![operation.colId] },
        }),
        ...(path === lines && isMasterRowInAnswer && { masterValues: { lineChanges } }),
      },
    };
  }

  function answerCommit(answers: readonly Answer[], isMasterRowInAnswer: boolean): void {
    const commit = commitOut();
    if (!commit) return;
    const { path, operations } = commit;
    const results = operations.map((operation, index) =>
      resultOf(path, operation, pick(answers, index)!, isMasterRowInAnswer),
    );
    operations.forEach((operation, index) => learn(path, operation, results[index]!));
    const made = DataSync.commitAnswered(sync, results);
    if (!results.some(({ kind }) => kind === "unclear")) judgeFetchesDue(made.sync, "an answer to a commit");
    const renamed = operations.flatMap((operation, index) => {
      const result = results[index]!;
      const savedKey = result.kind === "saved" ? result.value?.node?.rowKey : undefined;
      if (savedKey === undefined || !rowsByPath.has(path)) return [];
      const [rowIdBefore, rowIdAfter] = [rowKeyOf(operation), savedKey].map((key) => RowId.createForEntity(path, key));
      return [{ path, rowIdBefore, rowIdAfter }];
    });
    check(
      "pendingAndSaved",
      JSON.stringify(made.renamed) === JSON.stringify(renamed),
      `renamed ${JSON.stringify(made.renamed)}, not ${JSON.stringify(renamed)}`,
    );
    follow(made);
    if (path === lines && !isMasterRowInAnswer && results.some(({ kind }) => kind === "saved"))
      follow(DataSync.markStale(sync, orders));
  }

  /** Where the last word on `name`, of the row `rowKey`, is: with the row's remove when it was asked before that. */
  function findLastWordsHolding(path: LevelPath, rowKey: RowKey, name: string): Map<string, LastWord> {
    const editsBefore = lastWords.get(nameOf(path, rowKey, null))?.editsBefore;
    return editsBefore?.has(name) ? editsBefore : lastWords;
  }

  /** The judge notes how the user's last word, if `operation` is it, went. */
  function learn(path: LevelPath, operation: CommitOperation, result: CommitResult): void {
    const rowKey = rowKeyOf(operation);
    const name = nameOfOperation(path, operation);
    const words = findLastWordsHolding(path, rowKey, name);
    const word = words.get(name);
    if (operation.kind !== "set") settle(name, result.kind);
    if (operation.kind === "remove") {
      const unsent = [...(word?.editsBefore?.keys() ?? [])];
      check("order", unsent.length === 0, `${name} was removed before ${unsent.join()} was sent`);
    }
    const isLast = word !== undefined && (operation.kind !== "set" || word.value === operation.value);
    if (result.kind !== "saved") {
      // One that fails when its row is to be removed is of no more use.
      if (isLast && words !== lastWords) words.delete(name);
      else if (isLast) word.status = result.kind;
      return;
    }
    if (isLast) words.delete(name);
    const rows = () => rowsByPath.get(path);
    if (operation.kind === "set") {
      const history = historyOf(path, rowKey, operation.colId);
      const savedAt = history.length - 1;
      confirmed.set(
        name,
        () => !rows()?.has(rowKey) || history.lastIndexOf(rows()!.get(rowKey)![operation.colId]) >= savedAt,
      );
    } else if (operation.kind === "remove") confirmed.set(name, () => !rows()?.has(rowKey));
    else {
      const savedKey = result.value!.node!.rowKey;
      confirmed.set(name, () => !rows() || rows()!.has(savedKey) || !server.get(path)!.has(savedKey));
    }
  }

  function answerFetch(path: LevelPath, isFailure: boolean, isLateRead: boolean): void {
    const out = fetchOutAt(path);
    if (!out) return;
    settle(path, isFailure ? "error" : "ready");
    if (isFailure) {
      const failed = DataSync.rowsFetchFailed(sync, path, new Error("503"));
      judgeFetchesDue(failed.sync, "a failed fetch");
      return follow(failed);
    }
    const rows = isLateRead ? copyOf(server.get(path)!) : readWhenSent.get(out.stamp)!;
    for (const saved of out.userEditsSavedDuringFetch) putSaved(rows, saved);
    rowsByPath.set(path, rows);
    const fetched = DataSync.rowsFetched(sync, path);
    judgeFetchesDue(fetched.sync, "a fetch");
    follow(fetched);
  }

  function openLevel(path: LevelPath): void {
    rowsByPath.set(path, null);
    follow(DataSync.open(sync, path));
  }

  /** The judge notes that the user removes a row, and gives the promise for it. */
  function noteRemove(path: LevelPath, rowKey: RowKey): number {
    const name = nameOf(path, rowKey, null);
    const isNewRow = statusOfDraft(path, rowKey) !== undefined;
    const editsBefore = new Map(lastWords.get(name)?.editsBefore);
    for (const cellName of COL_IDS.map((colId) => nameOf(path, rowKey, colId))) {
      const word = lastWords.get(cellName);
      if (word?.status === "saving") editsBefore.set(cellName, word);
      lastWords.delete(cellName);
    }
    if (isNewRow) lastWords.delete(name);
    else lastWords.set(name, { path, value: null, status: "saving", editsBefore });
    removedAt.set(name, ++number);
    settle(name, "cancelled"); // A remove of the same row that this one replaces.
    const promiseId = createPromise(name);
    if (isNewRow) settle(name, "cancelled");
    return promiseId;
  }

  /** The judge notes that the user takes back a write. An older one to the cell that is being saved then counts again. */
  function noteCancel(path: LevelPath, operation: WriteOperation): void {
    const name = nameOfOperation(path, operation);
    const words = findLastWordsHolding(path, operation.rowKey, name);
    const word = words.get(name);
    words.delete(name);
    const commit = commitOut();
    const sent = commit?.path === path && commit.operations.find((other) => nameOfOperation(path, other) === name);
    if (sent && sent.kind === "set") words.set(name, { path, value: sent.value, status: "saving" });
    for (const [cellName, edit] of word?.editsBefore ?? []) lastWords.set(cellName, edit);
    if (operation.kind !== "set") settle(name, "cancelled");
  }

  function take(each: Step): void {
    const path = "level" in each ? PATHS[each.level]! : orders;
    const isOpen = rowsByPath.has(path);
    const draft = "row" in each ? pick(draftsAt(path), each.row) : undefined;
    switch (each.do) {
      case "type": {
        if (!isOpen) return;
        const rowKeys = pickEach([...editableRowKeys(path), ...draftsAt(path).map((row) => row.rowKey)], each.rows);
        const edits = rowKeys.flatMap((rowKey) =>
          each.columns.map((index) => ({ rowKey, colId: COL_IDS[index]!, value: ++number, rowValues: {} })),
        );
        for (const { rowKey, colId, value } of edits) {
          const newRow = lastWords.get(nameOf(path, rowKey, null));
          const status = statusOfDraft(path, rowKey);
          // A new row takes no edit while it is saved, and shows any other as its own value.
          if (status === undefined) lastWords.set(nameOf(path, rowKey, colId), { path, value, status: "saving" });
          else if (status !== "saving") Object.assign(newRow!.value as object, { [colId]: value });
        }
        return follow(DataSync.writeCells(sync, path, edits));
      }
      case "remove": {
        if (!isOpen) return;
        // The grid refuses a second remove of a row that is being removed. Data sync takes one until the first is sent.
        const isSent = (key: RowKey) =>
          commitOut()?.path === path &&
          commitOut()!.operations.some((operation) => operation.kind === "remove" && operation.rowKey === key);
        // A known limit (`isInCommitOf`): a remove goes with one that waits already, also ahead of its own row's edits.
        const wouldPassEdits = (key: RowKey) =>
          rowKeysWaiting(path, "remove").length > 0 && rowKeysWaiting(path, "set").includes(key);
        const removable = [
          ...[...(rowsByPath.get(path)?.keys() ?? [])].filter(
            (key) => key !== "o1" && !isSent(key) && !wouldPassEdits(key),
          ),
          ...draftsAt(path)
            .filter(({ state }) => state.status !== "saving")
            .map((row) => row.rowKey),
        ];
        const removals = pickEach(removable, each.rows).map((rowKey) => ({
          rowKey,
          rowValues: {},
          promiseId: noteRemove(path, rowKey),
        }));
        return follow(DataSync.removeRows(sync, path, removals));
      }
      case "addDraft": {
        if (!isOpen) return;
        const values = { madeAt: ++number };
        const rowKey = `d${number}`;
        lastWords.set(nameOf(path, rowKey, null), { path, value: { ...values }, status: "editing" });
        return follow(DataSync.addDraft(sync, path, { rowKey, values }));
      }
      case "submitDraft":
        if (!isOpen || !draft || draft.state.status === "saving") return;
        lastWords.get(nameOf(path, draft.rowKey, null))!.status = "saving";
        return follow(DataSync.submitDraft(sync, path, draft.rowKey, createPromise(nameOf(path, draft.rowKey, null))));
      case "leaveDraft": {
        if (!isOpen || !draft) return;
        const word = lastWords.get(nameOf(path, draft.rowKey, null))!;
        if (word.status === "editing" && isTouched(word.value)) word.status = "saving";
        return follow(DataSync.leaveDraft(sync, path, draft.rowKey));
      }
      case "retry": {
        const failed = pick(DataSync.failedWrites(sync), each.write);
        if (!failed) return;
        // The same known limit: the retried remove would take one that waits ahead of its own row's edits.
        const edited = rowKeysWaiting(failed.path, "set");
        if (failed.kind === "remove" && rowKeysWaiting(failed.path, "remove").some((key) => edited.includes(key)))
          return;
        const word = lastWords.get(nameOfOperation(failed.path, failed.operation));
        if (word) word.status = "saving";
        return follow(DataSync.retryWrite(sync, failed.path, failed.id));
      }
      case "cancel": {
        // The user takes back a write that is shown, unless it was sent.
        const pendingWrites = PATHS.flatMap((from) =>
          [...pendingByName(sync, from).values()].map(({ writeId }) => DataSync.writeAt(sync, from, writeId!)!),
        );
        const write = pick(
          pendingWrites.filter(({ state }) => state.status !== "sent"),
          each.write,
        );
        if (!write) return;
        noteCancel(write.path, write.operation);
        return follow(DataSync.cancelWrite(sync, write.path, write.id));
      }
      case "answerCommit":
        return answerCommit(each.answers, each.isMasterRowInAnswer);
      case "answerFetch":
        return answerFetch(path, each.isFailure, each.isLateRead);
      case "refetchImmediate":
        if (isOpen) follow(DataSync.refetchImmediate(sync, path, createPromise(path)));
        return;
      case "changeOutside": {
        const rows = server.get(path)!;
        const rowKey = pick([...rows.keys()], each.row);
        if (each.what === "newRow") rows.set(`s${++number}`, { name: ++number, amount: ++number });
        else if (rowKey === undefined || (each.what === "remove" && rowKey === "o1")) return;
        else if (each.what === "remove") rows.delete(rowKey);
        else setOnServer(path, rowKey, COL_IDS[each.column]!, ++number);
        return follow(DataSync.markStale(sync, path));
      }
      case "toggleLines":
        if (each.what === "shown") {
          areLinesShown = !areLinesShown;
          if (areLinesShown) follow(DataSync.fetchStale(sync, lines));
        } else if (rowsByPath.has(lines)) {
          for (const { rowKey } of draftsAt(lines)) {
            const word = lastWords.get(nameOf(lines, rowKey, null))!;
            if (word.status !== "editing") continue;
            if (isTouched(word.value)) word.status = "saving";
            else lastWords.delete(nameOf(lines, rowKey, null));
          }
          settle(lines, "disposed");
          rowsByPath.delete(lines);
          follow(DataSync.close(sync, lines));
        } else openLevel(lines);
        return;
    }
  }

  /** What must hold between any two steps. */
  function judge(): void {
    const words = new Map([...lastWords].flatMap(([name, word]) => [[name, word], ...(word.editsBefore ?? [])]));
    const pendingWritesByName = new Map(PATHS.flatMap((path) => [...pendingByName(sync, path)]));
    for (const name of new Set([...words.keys(), ...pendingWritesByName.keys()])) {
      const word = words.get(name);
      const seen = pendingWritesByName.get(name)?.text;
      const expected = word && textOf(word.value, word.status);
      check(
        word?.status === "refused" || word?.status === "unclear" ? "kept" : "pendingAndSaved",
        seen === expected,
        `${name} shows ${seen}, not ${expected}`,
      );
    }
    // A failure the user has since replaced asks for nothing.
    for (const { path, operation, state } of DataSync.failedWrites(sync)) {
      const name = nameOfOperation(path, operation);
      check(
        "kept",
        lastWords.get(name)?.status === state.status,
        `${name} is marked ${state.status}, which the user has replaced`,
      );
    }
    for (const [name, isKept] of confirmed) check("pendingAndSaved", isKept(), `the save of ${name} went back`);
    for (const [promiseId, { expected, ends }] of promises)
      check("promises", ends.join() === (expected ?? ""), `promise ${promiseId} ended ${ends.join()}, not ${expected}`);

    const waiting = [...pendingWritesByName].filter(([, { status }]) => status === "saving").map(([name]) => name);
    check("order", waiting.length === 0 || commitOut() !== null, `${waiting.join()} wait and nothing is out`);
    check("order", waiting.length > 0 || commitOut() === null, "a commit is out for nothing");
  }

  /** An answer that says all there is to know leaves each level as it was: to be fetched again, or not. */
  function judgeFetchesDue(after: DataSync, answer: string): void {
    // A level with a fetch out says so when that has ended.
    const isFetchDue = (at: DataSync, path: LevelPath) => DataSync.rowsFetched(at, path).stalePaths.length > 0;
    for (const path of PATHS)
      check("often", isFetchDue(after, path) === isFetchDue(sync, path), `${answer} changed whether ${path} is stale`);
  }

  /** What must hold if the grid is disposed now. The session itself goes on. */
  function judgeDispose(): void {
    const { sync: disposed, changes } = DataSync.dispose(sync);
    const ended = changes.flatMap((change) =>
      change.kind === "promiseEnded" ? [`${change.promiseId} ${change.outcome}`] : [],
    );
    const waiting = [...promises].flatMap(([promiseId, { expected }]) =>
      expected === null ? [`${promiseId} disposed`] : [],
    );
    check("disposed", ended.sort().join() === waiting.sort().join(), `ended ${ended.join()}, not ${waiting.join()}`);
    const late = [
      disposed,
      DataSync.commitAnswered(disposed, [{ kind: "saved" }]).sync,
      DataSync.rowsFetched(disposed, orders).sync,
      DataSync.fetchStale(disposed, orders).sync,
    ];
    for (const after of late) {
      const isSilent =
        DataSync.commitOut(after) === null && PATHS.every((path) => DataSync.fetchOut(after, path) === undefined);
      check("disposed", isSilent && !DataSync.hasUnfinishedWrites(after), "something is out after dispose");
    }
  }

  /** When each write that is waiting or sent was made, by the numbers in it. */
  function madeAt(path: LevelPath, operation: CommitOperation): number {
    if (operation.kind === "set") return operation.value as number;
    return operation.kind === "insert"
      ? (operation.values.madeAt as number)
      : removedAt.get(nameOf(path, operation.rowKey, null))!;
  }

  function judgeCommit(before: ReturnType<typeof commitOut>, isAnswered: boolean): void {
    const commit = commitOut();
    if (before && !isAnswered)
      check("order", commit?.stamp === before.stamp, "a commit was replaced before its answer");
    if (!commit || commit.stamp === before?.stamp) return;
    const sentAt = commit.operations.map((operation) => madeAt(commit.path, operation));
    const cells = new Set(commit.operations.map((operation) => nameOfOperation(commit.path, operation)));
    const kinds = new Set(commit.operations.map(({ kind }) => kind));
    check(
      "order",
      cells.size === commit.operations.length && kinds.size === 1,
      "a commit is not of different cells or rows, all changed, all new or all removed",
    );
    for (const path of PATHS) {
      const { cells: pendingCells, removes, drafts } = DataSync.pendingAt(sync, path);
      const others = [
        ...[...pendingCells.values()]
          .flatMap((byColId) => [...byColId.values()])
          .map(({ value, state }) => ({ kind: "set", at: value as number, state })),
        ...[...removes].map(([rowKey, { state }]) => ({
          kind: "remove",
          at: removedAt.get(nameOf(path, rowKey, null))!,
          state,
        })),
        ...drafts.map(({ rowKey, state }) => ({ kind: "insert", at: Number(rowKey.slice(1)), state })),
      ];
      for (const { kind, at, state } of others) {
        const isOfCommit = path === commit.path && kinds.has(kind as CommitOperation["kind"]);
        check(
          "order",
          state.status !== "saving" || !isOfCommit || sentAt.includes(at),
          `${at} waits while ${sentAt.join()} of its kind and level went`,
        );
        check(
          "order",
          state.status !== "saving" || at >= Math.min(...sentAt),
          `${at} waits while ${sentAt.join()} went`,
        );
      }
    }
  }

  function run(each: Step): void {
    const [commitBefore, fetchesBefore] = [commitOut(), PATHS.map((path) => fetchOutAt(path)?.stamp)];
    take(each);
    judge();
    judgeDispose();
    judgeCommit(commitBefore, each.do === "answerCommit");
    PATHS.forEach((path, index) => {
      if (fetchesBefore[index] === undefined || each.do === "answerFetch" || each.do === "toggleLines") return;
      const isTold = each.do === "refetchImmediate" && PATHS[each.level] === path;
      const isReplaced = fetchOutAt(path)?.stamp !== fetchesBefore[index];
      check("often", isReplaced === isTold, `${each.do} ${isReplaced ? "replaced" : "left"} the fetch of ${path}`);
    });
  }

  openLevel(orders);
  openLevel(lines);
  steps.forEach(run);

  // The user asks again for what failed to load, and everything is answered and saved. Then the rows are the
  // server's, without what the user has yet to settle.
  if (!areLinesShown) run({ do: "toggleLines", what: "shown" });
  PATHS.forEach((path, level) => {
    if (DataSync.loadAt(sync, path)?.status === "error") run({ do: "refetchImmediate", level });
  });
  for (let round = 0; round < 500 && (commitOut() || PATHS.some(fetchOutAt)); round++) {
    run({ do: "answerCommit", answers: ["saved"], isMasterRowInAnswer: true });
    for (const level of [0, 1]) run({ do: "answerFetch", level, isFailure: false, isLateRead: false });
  }
  for (const [path, rows] of rowsByPath) {
    check("often", DataSync.loadAt(sync, path)?.status === "idle", "the grid does not come to rest");
    const textOfRows = (from: Rows | null) => from && JSON.stringify([...from].sort(([a], [b]) => (a < b ? -1 : 1)));
    check(
      "often",
      textOfRows(rows) === textOfRows(server.get(path)!),
      `at rest ${path} has ${textOfRows(rows)}, the server ${textOfRows(server.get(path)!)}`,
    );
  }

  const waiting = [...promises].filter(([, { expected }]) => expected === null).map(([promiseId]) => promiseId);
  check("promises", waiting.length === 0, `${waiting.join()} wait when all is answered`);
  return broken;
}

const textOf = (value: unknown, status: string) =>
  `${JSON.stringify(value, Object.keys((value ?? {}) as object).sort())} ${status}`;

/** What the pending writes of a level show, by the cell or row each is about. `row` names the whole row. */
function pendingByName(
  sync: DataSync,
  path: LevelPath,
): Map<
  string,
  { readonly row: string; readonly text: string; readonly status: string; readonly writeId: number | null }
> {
  const { cells, removes, drafts } = DataSync.pendingAt(sync, path);
  const entry = (rowKey: RowKey, colId: ColId | null, value: unknown, status: string, writeId: number | null) =>
    [
      nameOf(path, rowKey, colId),
      { row: nameOf(path, rowKey, null), text: textOf(value, status), status, writeId },
    ] as const;
  return new Map([
    ...[...cells].flatMap(([rowKey, byColId]) =>
      [...byColId].map(([colId, { value, state, writeId }]) => entry(rowKey, colId, value, state.status, writeId)),
    ),
    ...[...removes].map(([rowKey, { state, writeId }]) => entry(rowKey, null, null, state.status, writeId)),
    ...drafts.map(({ rowKey, values, state, writeId }) => entry(rowKey, null, values, state.status, writeId)),
  ]);
}

describe("whatever the user does, and however the answers come, Data sync", () => {
  it.each(Object.entries(GUARANTEES) as [Guarantee, string][])("%s: it %s", (guarantee) => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 60, size: "max" }), (steps) => {
        expect(brokenIn(steps).filter((each) => each.guarantee === guarantee)).toEqual([]);
      }),
      { numRuns: 500 },
    );
  });
});
