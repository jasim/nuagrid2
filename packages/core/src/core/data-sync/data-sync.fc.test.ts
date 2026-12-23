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
} from "../shared";
import { DataSync, type SyncTransition } from "./index";

// What Data sync guarantees, whatever the user does and in whatever order the
// answers come. A session is a user, a server and a grid's rows around a real
// `DataSync`. It is judged after every step, by what those three know:
//
// - The server is a table. It keeps every value each cell has had, in order.
// - The grid's rows are what a fetch read and what `saved` and
//   `savedMeanwhile` put on them, and nothing else. A level has none until its
//   first answer: a save that comes before it is on the fetch that is out.
// - For each cell, removed row and new row, `lastWord` is what the user last
//   asked of it, until that is saved or taken back.
//
// Every value is a number never used before, so a value says when it was made.
// So do the keys of new rows.

const orders = LevelPath.root("orders");
const lines = LevelPath.child(orders, "o1", "lines");
const PATHS = [orders, lines];
const COL_IDS = ["name", "amount"];

const GUARANTEES = {
  order: "sends writes in the order the user made them, one commit at a time, and always one while any can be sent",
  shown:
    "shows the user's own writes until they are answered, and the rows keep what was saved whatever a fetch brings",
  latest: "has one fetch out for a list at most, and ends each promise once",
  often: "never replaces a fetch because of a save or an outside change, and the rows come to equal the server's",
  kept: "neither drops nor decides a write that failed, whatever else happens",
  disposed: "sends nothing after dispose",
} as const;
type Guarantee = keyof typeof GUARANTEES;

type Step =
  | {
      readonly do: "type" | "remove" | "leaveDraft" | "submitDraft";
      readonly level: number;
      readonly row: number;
      readonly col: number;
    }
  | { readonly do: "addDraft"; readonly level: number; readonly byHost: boolean }
  | { readonly do: "retry" | "cancel"; readonly write: number }
  | { readonly do: "answerCommit"; readonly answers: readonly Answer[] }
  /** `readsLate`: the server read the rows when it answered, not when it was asked. */
  | { readonly do: "answerFetch"; readonly level: number; readonly fails: boolean; readonly readsLate: boolean }
  | { readonly do: "timer" | "refetchImmediate"; readonly level: number }
  | { readonly do: "changeOutside"; readonly level: number; readonly row: number; readonly col: number }
  /** The lines level closes, or opens, shown or hidden; or it is shown or hidden. */
  | { readonly do: "toggleLines"; readonly what: "open" | "shown" };
/** "lost" and "applied" are the two truths behind an unclear save. */
type Answer = "saved" | "refused" | "lost" | "applied";

const nat = fc.nat({ max: 20 });
const cell = { level: fc.nat({ max: 1 }), row: nat, col: fc.nat({ max: COL_IDS.length - 1 }) };
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ do: fc.constant("type" as const), ...cell }) },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constantFrom("remove" as const, "leaveDraft" as const, "submitDraft" as const),
      ...cell,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ do: fc.constant("addDraft" as const), level: cell.level, byHost: fc.boolean() }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constantFrom("retry" as const, "cancel" as const), write: nat }) },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constant("answerCommit" as const),
      answers: fc.array(fc.constantFrom<Answer>("saved", "saved", "refused", "lost", "applied"), {
        minLength: COL_IDS.length,
        maxLength: COL_IDS.length,
      }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant("answerFetch" as const),
      level: cell.level,
      fails: fc.boolean(),
      readsLate: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constantFrom("timer" as const, "refetchImmediate" as const), level: cell.level }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("changeOutside" as const), ...cell }) },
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
const pick = <Item>(items: readonly Item[], index: number): Item | undefined => items[index % items.length];

/** Puts a save on rows, as whoever holds a level's rows does. */
function putSaved(rows: Rows, saved: Saved): void {
  if (saved.kind === "insert") rows.set(saved.node.rowKey, { ...saved.node.values });
  if (saved.kind === "remove") rows.delete(saved.rowKey);
  if (saved.kind === "values" && rows.has(saved.rowKey)) Object.assign(rows.get(saved.rowKey)!, saved.values);
}

/** What the user last asked of a cell, a row or a new row, and how that stands. */
type LastWord = { readonly path: LevelPath; readonly value: unknown; status: string };

/** Runs a session and gives each guarantee it broke, with what was seen. */
function brokenIn(
  steps: readonly Step[],
  refreshDelayMilliseconds: number | null,
): readonly { readonly guarantee: Guarantee; readonly seen: string }[] {
  const broken: { guarantee: Guarantee; seen: string }[] = [];
  const check = (guarantee: Guarantee, holds: boolean, seen: string) =>
    void (holds || broken.push({ guarantee, seen }));
  let number = 0;
  let sync = DataSync.create({ refreshDelayMilliseconds, shapes: {} });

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
  const promises = new Map<number, number>();
  const createPromise = () => {
    promises.set(++number, 0);
    return number;
  };

  const fetchOutAt = (path: LevelPath) => DataSync.requestsOut(sync, path).fetches[0];
  const commitOut = () => DataSync.gridRequestsOut(sync).commit;
  const draftsAt = (path: LevelPath) => DataSync.pendingAt(sync, path).drafts;
  const statusOfDraft = (path: LevelPath, rowKey: RowKey) =>
    draftsAt(path).find((draft) => draft.rowKey === rowKey)?.state.status;
  const listedRowKeys = (path: LevelPath) => {
    const { removes } = DataSync.pendingAt(sync, path);
    return [...(rowsByPath.get(path)?.keys() ?? [])].filter((rowKey) => removes.get(rowKey)?.status !== "saving");
  };

  /** Stores a transition and follows it, as the grid does. */
  function follow(made: SyncTransition): void {
    const pendingBefore = new Map(PATHS.map((path) => [path, pendingByName(sync, path)]));
    sync = made.sync;
    for (const { path, rowIdBefore, rowIdAfter } of made.renamed)
      check(
        "shown",
        RowId.levelPath(rowIdBefore) === path && RowId.levelPath(rowIdAfter) === path,
        "a rename to another level",
      );
    for (const saved of made.saved) {
      check("shown", rowsByPath.has(saved.path), `a save for ${saved.path}, which is not open`);
      const rows = rowsByPath.get(saved.path);
      if (rows) putSaved(rows, saved);
    }
    for (const change of made.changes)
      if (change.kind === "promiseEnded") promises.set(change.promiseId, (promises.get(change.promiseId) ?? 0) + 1);

    // Whoever drew a level's pending writes draws again only what is named.
    const named = new Set(made.pendingChanged.map(({ path, rowKey, colId }) => nameOf(path, rowKey, colId)));
    for (const path of PATHS) {
      if (DataSync.loadAt(sync, DataSync.topListOf(path)) === undefined) continue;
      const [before, after] = [pendingBefore.get(path)!, pendingByName(sync, path)];
      for (const [name, { row }] of new Map([...before, ...after])) {
        const isSame = before.get(name)?.text === after.get(name)?.text;
        check("shown", isSame || named.has(name) || named.has(row), `${name} changed and was not named`);
      }
    }
    noteSent();
    for (const path of made.stalePaths) if (isShown(path)) follow(DataSync.fetchStale(sync, path));
  }

  function noteSent(): void {
    for (const path of PATHS) {
      const { fetches } = DataSync.requestsOut(sync, path);
      check("latest", fetches.length <= 1, `${fetches.length} fetches out`);
      for (const { stamp } of fetches) if (!readWhenSent.has(stamp)) readWhenSent.set(stamp, copyOf(server.get(path)!));
    }
  }

  /** The server does what `operation` asks. False when it cannot. */
  function applyOnServer(path: LevelPath, operation: CommitOperation): RowNode | boolean {
    const rows = server.get(path)!;
    if (operation.kind !== "insert" && !rows.has(operation.rowKey)) return false;
    if (path === lines) setOnServer(orders, "o1", "lineChanges", ++number);
    if (operation.kind === "set") setOnServer(path, operation.rowKey, operation.colId, operation.value);
    if (operation.kind === "remove") rows.delete(operation.rowKey);
    if (operation.kind !== "insert") return true;
    const node = { ...operation.node, rowKey: `s${++number}` };
    rows.set(node.rowKey, { ...node.values });
    return node;
  }

  function resultOf(path: LevelPath, operation: CommitOperation, answer: Answer): CommitResult {
    if (answer === "refused") return { status: "refused", reason: "refused" };
    if (answer === "lost") return { status: "unclear", reason: "lost" };
    const applied = applyOnServer(path, operation);
    if (applied === false) return { status: "refused", reason: "no such row" };
    if (answer === "applied") return { status: "unclear", reason: "lost" };
    return applied === true ? { status: "saved" } : { status: "saved", value: { node: applied } };
  }

  function answerCommit(answers: readonly Answer[]): void {
    const commit = commitOut();
    if (!commit) return;
    const { path, operations } = commit;
    const results = operations.map((operation, index) => resultOf(path, operation, answers[index]!));
    operations.forEach((operation, index) => learn(path, operation, results[index]!));
    follow(DataSync.commitAnswered(sync, results));
  }

  /** The judge notes how the user's last word, if `operation` is it, went. */
  function learn(path: LevelPath, operation: CommitOperation, result: CommitResult): void {
    const rowKey = operation.kind === "insert" ? operation.node.rowKey : operation.rowKey;
    const name = nameOf(path, rowKey, operation.kind === "set" ? operation.colId : null);
    const word = lastWords.get(name);
    const isLast = word !== undefined && (operation.kind !== "set" || word.value === operation.value);
    if (result.status !== "saved") {
      if (isLast) word.status = result.status;
      return;
    }
    if (isLast) lastWords.delete(name);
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

  function answerFetch(path: LevelPath, fails: boolean, readsLate: boolean): void {
    const out = DataSync.fetchOut(sync, DataSync.topListOf(path));
    if (!out) return;
    if (fails) return follow(DataSync.rowsFetchFailed(sync, path, new Error("503")));
    const rows = readsLate ? copyOf(server.get(path)!) : readWhenSent.get(out.stamp)!;
    for (const saved of out.savedMeanwhile) putSaved(rows, saved);
    rowsByPath.set(path, rows);
    follow(DataSync.rowsFetched(sync, path));
  }

  function openLevel(path: LevelPath): void {
    rowsByPath.set(path, null);
    follow(DataSync.open(sync, path));
  }

  function take(each: Step): void {
    const path = "level" in each ? PATHS[each.level]! : orders;
    const isOpen = rowsByPath.has(path);
    const draft = "row" in each ? pick(draftsAt(path), each.row) : undefined;
    switch (each.do) {
      case "type": {
        const rowKey = pick([...listedRowKeys(path), ...draftsAt(path).map((row) => row.rowKey)], each.row);
        if (!isOpen || rowKey === undefined) return;
        const colId = COL_IDS[each.col]!;
        const value = ++number;
        const newRow = lastWords.get(nameOf(path, rowKey, null));
        const status = statusOfDraft(path, rowKey);
        // A new row takes no edit while it is saved, and shows any other as its own value.
        if (status === undefined) lastWords.set(nameOf(path, rowKey, colId), { path, value, status: "saving" });
        else if (status !== "saving") Object.assign(newRow!.value as object, { [colId]: value });
        return follow(DataSync.write(sync, path, [{ rowKey, colId, value, rowValues: {} }]));
      }
      case "remove": {
        // A host may remove a row again before its remove is sent.
        const isSent = (key: RowKey) =>
          commitOut()?.path === path &&
          commitOut()!.operations.some((operation) => operation.kind === "remove" && operation.rowKey === key);
        const rowKey = pick(
          [...(rowsByPath.get(path)?.keys() ?? [])]
            .filter((key) => key !== "o1" && !isSent(key))
            .concat(draftsAt(path).map((row) => row.rowKey)),
          each.row,
        );
        if (!isOpen || rowKey === undefined) return;
        const name = nameOf(path, rowKey, null);
        const status = statusOfDraft(path, rowKey);
        if (status === "saving") return follow(DataSync.removeRows(sync, path, [{ rowKey, rowValues: {} }]));
        for (const colId of COL_IDS) lastWords.delete(nameOf(path, rowKey, colId));
        lastWords.delete(name);
        if (status === undefined) lastWords.set(name, { path, value: null, status: "saving" });
        removedAt.set(name, ++number);
        return follow(DataSync.removeRows(sync, path, [{ rowKey, rowValues: {}, promiseId: createPromise() }]));
      }
      case "addDraft": {
        if (!isOpen) return;
        const rowKey = `d${++number}`;
        lastWords.set(nameOf(path, rowKey, null), { path, value: {}, status: "editing" });
        return follow(
          DataSync.addDraft(
            sync,
            path,
            { rowKey, levelName: LevelPath.levelName(path), values: {} },
            each.byHost ? "host" : "user",
          ),
        );
      }
      case "submitDraft":
        if (!isOpen || !draft || draft.state.status === "saving") return;
        lastWords.get(nameOf(path, draft.rowKey, null))!.status = "saving";
        return follow(DataSync.submitDraft(sync, path, draft.rowKey, createPromise()));
      case "leaveDraft": {
        if (!isOpen || !draft) return;
        const word = lastWords.get(nameOf(path, draft.rowKey, null))!;
        const isTouched = Object.keys(word.value as object).length > 0;
        if (word.status === "editing" && isTouched) word.status = "saving";
        follow(DataSync.leaveDraft(sync, path, draft.rowKey));
        // Whether one nobody typed in stays depends on who made it, and it is no one's work.
        if (!isTouched && statusOfDraft(path, draft.rowKey) === undefined)
          lastWords.delete(nameOf(path, draft.rowKey, null));
        return;
      }
      case "retry":
      case "cancel": {
        const failed = pick(DataSync.failedWrites(sync), each.write);
        if (!failed) return;
        const { operation } = failed;
        const name = nameOf(
          failed.path,
          operation.kind === "insert" ? operation.node.rowKey : operation.rowKey,
          operation.kind === "set" ? operation.colId : null,
        );
        if (each.do === "cancel") lastWords.delete(name);
        else if (lastWords.has(name)) lastWords.get(name)!.status = "saving";
        return follow(
          (each.do === "cancel" ? DataSync.cancelWrite : DataSync.retryWrite)(sync, failed.path, failed.id),
        );
      }
      case "answerCommit":
        return answerCommit(each.answers);
      case "answerFetch":
        return answerFetch(path, each.fails, each.readsLate);
      case "timer":
        if (DataSync.requestsOut(sync, path).timer) follow(DataSync.refreshDue(sync, path));
        return;
      case "refetchImmediate":
        if (isOpen) follow(DataSync.refetchImmediate(sync, path, createPromise()));
        return;
      case "changeOutside": {
        const rowKey = pick([...server.get(path)!.keys()], each.row);
        if (rowKey === undefined) return;
        setOnServer(path, rowKey, COL_IDS[each.col]!, ++number);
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
            if (Object.keys(word.value as object).length > 0) word.status = "saving";
            else lastWords.delete(nameOf(lines, rowKey, null));
          }
          rowsByPath.delete(lines);
          follow(DataSync.close(sync, lines));
        } else openLevel(lines);
        return;
    }
  }

  /** What must hold between any two steps. */
  function judge(): void {
    for (const [name, word] of lastWords) {
      const seen = pendingByName(sync, word.path).get(name)?.text;
      const expected = textOf(word.value, word.status);
      check(
        word.status === "refused" || word.status === "unclear" ? "kept" : "shown",
        seen === expected,
        `${name} shows ${seen}, not ${expected}`,
      );
    }
    // A failure the user has since replaced asks for nothing.
    for (const { path, operation, state } of DataSync.failedWrites(sync)) {
      const name = nameOf(
        path,
        operation.kind === "insert" ? operation.node.rowKey : operation.rowKey,
        operation.kind === "set" ? operation.colId : null,
      );
      check(
        "kept",
        lastWords.get(name)?.status === state.status,
        `${name} is marked ${state.status}, which the user has replaced`,
      );
    }
    for (const [name, isKept] of confirmed) check("shown", isKept(), `the save of ${name} went back`);

    const waiting = PATHS.flatMap((path) =>
      [...pendingByName(sync, path)].filter(([, { status }]) => status === "saving").map(([name]) => name),
    );
    check("order", waiting.length === 0 || commitOut() !== null, `${waiting.join()} wait and nothing is out`);
    check("order", waiting.length > 0 || commitOut() === null, "a commit is out for nothing");
  }

  /** When each write that is waiting or sent was made, by the numbers in it. */
  function madeAt(path: LevelPath, operation: CommitOperation): number {
    if (operation.kind === "set") return operation.value as number;
    return operation.kind === "insert"
      ? Number(operation.node.rowKey.slice(1))
      : removedAt.get(nameOf(path, operation.rowKey, null))!;
  }

  function judgeCommit(before: ReturnType<typeof commitOut>, wasAnswered: boolean): void {
    const commit = commitOut();
    if (before && !wasAnswered)
      check("order", commit?.stamp === before.stamp, "a commit was replaced before its answer");
    if (!commit || commit.stamp === before?.stamp) return;
    const sentAt = commit.operations.map((operation) => madeAt(commit.path, operation));
    const cells = new Set(
      commit.operations.map((operation) =>
        operation.kind === "set" ? `${operation.rowKey} ${operation.colId}` : "whole row",
      ),
    );
    const rowKeys = new Set(
      commit.operations.map((operation) => (operation.kind === "insert" ? operation.node.rowKey : operation.rowKey)),
    );
    check(
      "order",
      cells.size === commit.operations.length && rowKeys.size === 1,
      "a commit is not of different cells of one row",
    );
    for (const path of PATHS) {
      const { cells: pendingCells, removes, drafts } = DataSync.pendingAt(sync, path);
      const others = [
        ...[...pendingCells.values()]
          .flatMap((byColId) => [...byColId.values()])
          .map(({ value, state }) => ({ at: value as number, state })),
        ...[...removes].map(([rowKey, state]) => ({ at: removedAt.get(nameOf(path, rowKey, null))!, state })),
        ...drafts.map(({ rowKey, state }) => ({ at: Number(rowKey.slice(1)), state })),
      ];
      for (const { at, state } of others) {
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
    judgeCommit(commitBefore, each.do === "answerCommit");
    PATHS.forEach((path, index) => {
      if (
        fetchesBefore[index] === undefined ||
        each.do === "answerFetch" ||
        each.do === "refetchImmediate" ||
        each.do === "toggleLines"
      )
        return;
      check("often", fetchOutAt(path)?.stamp === fetchesBefore[index], `${each.do} replaced a fetch`);
    });
  }

  openLevel(orders);
  openLevel(lines);
  steps.forEach(run);

  // Everything is answered and saved. Then the rows are the server's, without what the user has yet to settle.
  if (!areLinesShown) run({ do: "toggleLines", what: "shown" });
  for (
    let round = 0;
    round < 500 && (commitOut() || PATHS.some((path) => fetchOutAt(path) || DataSync.requestsOut(sync, path).timer));
    round++
  ) {
    run({ do: "answerCommit", answers: ["saved", "saved"] });
    for (const level of [0, 1]) {
      run({ do: "answerFetch", level, fails: false, readsLate: false });
      run({ do: "timer", level });
    }
  }
  for (const [path, rows] of rowsByPath) {
    const load = DataSync.loadAt(sync, DataSync.topListOf(path));
    if (load?.status !== "idle") {
      // A fetch that failed waits for the user, so its rows may be old.
      check("often", load?.status === "error", "the grid does not come to rest");
      continue;
    }
    const textOfRows = (from: Rows | null) =>
      from &&
      JSON.stringify(
        [...from]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([rowKey, { lineChanges, ...values }]) => [
            rowKey,
            values,
            refreshDelayMilliseconds === null ? null : lineChanges,
          ]),
      );
    check(
      "often",
      textOfRows(rows) === textOfRows(server.get(path)!),
      `at rest ${path} has ${textOfRows(rows)}, the server ${textOfRows(server.get(path)!)}`,
    );
  }

  follow(DataSync.dispose(sync));
  for (const [promiseId, ends] of promises) check("latest", ends === 1, `promise ${promiseId} ended ${ends} times`);
  const late = [
    DataSync.commitAnswered(sync, [{ status: "saved" }]),
    DataSync.rowsFetched(sync, orders),
    DataSync.refreshDue(sync, orders),
    DataSync.fetchStale(sync, orders),
  ];
  for (const { sync: after } of late) {
    const isSilent =
      DataSync.gridRequestsOut(after).commit === null &&
      PATHS.every(
        (path) =>
          DataSync.requestsOut(after, path).fetches.length === 0 && DataSync.requestsOut(after, path).timer === null,
      );
    check("disposed", isSilent && !DataSync.hasUnfinishedWrites(after), "something is out after dispose");
  }
  return broken;
}

const textOf = (value: unknown, status: string) =>
  `${JSON.stringify(value, Object.keys((value ?? {}) as object).sort())} ${status}`;

/** What the pending writes of a level show, by the cell or row each is about. `row` names the whole row. */
function pendingByName(
  sync: DataSync,
  path: LevelPath,
): Map<string, { readonly row: string; readonly text: string; readonly status: string }> {
  const { cells, removes, drafts } = DataSync.pendingAt(sync, path);
  const entry = (rowKey: RowKey, colId: ColId | null, value: unknown, status: string) =>
    [nameOf(path, rowKey, colId), { row: nameOf(path, rowKey, null), text: textOf(value, status), status }] as const;
  return new Map([
    ...[...cells].flatMap(([rowKey, byColId]) =>
      [...byColId].map(([colId, { value, state }]) => entry(rowKey, colId, value, state.status)),
    ),
    ...[...removes].map(([rowKey, state]) => entry(rowKey, null, null, state.status)),
    ...drafts.map(({ rowKey, values, state }) => entry(rowKey, null, values, state.status)),
  ]);
}

describe("whatever the user does, and however the answers come, Data sync", () => {
  it.each(Object.entries(GUARANTEES) as [Guarantee, string][])("%s: it %s", (guarantee) => {
    fc.assert(
      fc.property(
        fc.array(step, { maxLength: 60, size: "max" }),
        fc.constantFrom(null, 0, 5_000),
        (steps, refreshDelayMilliseconds) => {
          expect(brokenIn(steps, refreshDelayMilliseconds).filter((each) => each.guarantee === guarantee)).toEqual([]);
        },
      ),
      { numRuns: 500 },
    );
  });
});
