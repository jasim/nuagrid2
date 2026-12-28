// The orders and lines of the page, as a server would have them, and the data
// source that gives them to the grid.
//
// It is also what the specs judge the page by, so it is plain lists and knows
// nothing of what a grid does with them. A fetch reads the rows as they are when
// it is sent. In a held store it then waits, without any timer, until
// `answerFetch` or `failFetch` names it, also when the grid has aborted it by
// then, as a server that is late does.
//
// Fetches and new rows are named by their level and never by a count over the
// whole run, so that when a trace is shrunk, leaving out what happened in one
// level does not rename what happened in another.
import {
  pathEdgesOf,
  levelNameOf,
  type CommitOperation,
  type CommitResult,
  type DataSource,
  type FetchAnswer,
  type LevelPath,
  type OutsideRowsChange,
  type RowNode,
} from "@strata/core";

/** "orders", or "lines of 1001". */
export type LevelLabel = string;

/** What happens to one level's rows, outside the grid. */
export type RowsCommand =
  | { do: "addFirst"; levelLabel: LevelLabel }
  | { do: "rewrite" | "remove" | "moveLast"; levelLabel: LevelLabel; rowKey: string };

/** Names the oldest fetch of a level that is, or is not, aborted. */
export type UnansweredFetch = { levelLabel: LevelLabel; isAborted: boolean };

export type OrdersStore = {
  readonly dataSource: DataSource;
  /** The orders as they are now, each with its lines. */
  orders(): readonly RowNode[];
  /** Oldest first. */
  unansweredFetches(): readonly UnansweredFetch[];
  /** The levels whose last fetch failed. */
  failedLevels(): readonly LevelLabel[];
  /** How many fetches were ever sent. */
  sentFetchCount(): number;
  subscriptionCount(): number;
  answerFetch(fetch: UnansweredFetch): void;
  failFetch(fetch: UnansweredFetch): void;
  /** Changes the rows, and tells whoever subscribed. */
  changeRows(change: RowsCommand): void;
};

/** Why a fetch failed that `failFetch` named. */
export class FetchRefused extends Error {}

type WaitingFetch = {
  readonly level: LevelLabel;
  readonly signal: AbortSignal;
  readonly answer: FetchAnswer;
  readonly resolve: (answer: FetchAnswer) => void;
  readonly reject: (error: Error) => void;
};

/** A text that has this word in it is refused when it is to be saved. */
export const REFUSED_WORD = "refused";

/**
 * `isHeld`: fetches wait to be named. Otherwise each is answered at once.
 * `isSaving`: cells and new rows can be written, and each save is answered at once.
 */
export function createOrdersStore(
  initialOrders: readonly RowNode[],
  { isHeld, isSaving }: { readonly isHeld: boolean; readonly isSaving: boolean },
): OrdersStore {
  let orders = initialOrders;
  let sentFetchCount = 0;
  /** By level. Numbers what is added or rewritten in it, so that no key comes back and no row gets a text it had. */
  const changeCounts = new Map<LevelLabel, number>();
  /** In the order they were sent. */
  const waiting = new Set<WaitingFetch>();
  const failedLevels = new Set<LevelLabel>();
  const listeners = new Set<(change: OutsideRowsChange) => void>();
  /** The path by which the grid named each level it fetched. */
  const pathByLevel = new Map<LevelLabel, LevelPath>();

  const linesOf = (order: RowNode | undefined) => (order?.childLevels?.lines ?? []) as readonly RowNode[];
  const findOrderOfLines = (level: LevelLabel) => orders.find(({ rowKey }) => labelOfLines(rowKey) === level);
  const rowsOf = (level: LevelLabel) => (level === ORDERS ? orders : linesOf(findOrderOfLines(level)));

  function takeFetch({ levelLabel, isAborted }: UnansweredFetch): WaitingFetch {
    const fetch = [...waiting].find((each) => each.level === levelLabel && each.signal.aborted === isAborted);
    if (!fetch) throw new Error(`No ${isAborted ? "aborted " : ""}fetch of ${levelLabel} waits`);
    waiting.delete(fetch);
    return fetch;
  }

  function countChange(level: LevelLabel): number {
    const changeCount = (changeCounts.get(level) ?? FIRST_CHANGE) + 1;
    changeCounts.set(level, changeCount);
    return changeCount;
  }

  function changedRows(change: RowsCommand): readonly RowNode[] {
    const rows = rowsOf(change.levelLabel);
    const changeCount = countChange(change.levelLabel);
    if (change.do === "addFirst") return [createRow(change.levelLabel, changeCount), ...rows];
    const row = rows.find(({ rowKey }) => rowKey === change.rowKey);
    if (!row) throw new Error(`No row ${change.rowKey} in ${change.levelLabel}`);
    const others = rows.filter((each) => each !== row);
    switch (change.do) {
      case "remove":
        return others;
      case "moveLast":
        return [...others, row];
      case "rewrite":
        return rows.map((each) =>
          each === row ? { ...row, values: { ...row.values, ...valuesAt(change.levelLabel, changeCount) } } : each,
        );
    }
  }

  function replaceRows(level: LevelLabel, rows: readonly RowNode[]): void {
    if (level === ORDERS) orders = rows;
    else {
      const changedOrder = findOrderOfLines(level);
      orders = orders.map((order) => (order === changedOrder ? { ...order, childLevels: { lines: rows } } : order));
    }
  }

  /** Gives a new row its key, as a server does, and puts it last. */
  function save(level: LevelLabel, operation: CommitOperation): CommitResult {
    if (operation.kind === "remove") throw new Error("The page has no control that removes a row");
    const values = operation.kind === "set" ? [operation.value] : Object.values(operation.values);
    if (values.some((value) => String(value).includes(REFUSED_WORD)))
      return { kind: "refused", reason: "The page refuses this word" };
    if (operation.kind === "insert") {
      const node = { rowKey: `n${countChange(level)}`, levelName: "lines", values: operation.values };
      replaceRows(level, [...rowsOf(level), node]);
      return { kind: "saved", value: { node } };
    }
    const { rowKey, colId, value } = operation;
    replaceRows(
      level,
      rowsOf(level).map((row) => (row.rowKey === rowKey ? { ...row, values: { ...row.values, [colId]: value } } : row)),
    );
    return { kind: "saved" };
  }

  return {
    dataSource: {
      ...(isSaving && {
        commit: (path: LevelPath, operations: readonly CommitOperation[]) =>
          operations.map((operation) => save(labelOf(path), operation)),
      }),
      fetch({ path }, signal) {
        const level = labelOf(path);
        const answer = { nodes: rowsOf(level) };
        sentFetchCount++;
        pathByLevel.set(level, path);
        failedLevels.delete(level);
        if (!isHeld) return answer;
        return new Promise((resolve, reject) => waiting.add({ level, signal, answer, resolve, reject }));
      },
      subscribeRowsChanged(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    orders: () => orders,
    unansweredFetches: () =>
      [...waiting].map(({ level, signal }) => ({ levelLabel: level, isAborted: signal.aborted })),
    failedLevels: () => [...failedLevels],
    sentFetchCount: () => sentFetchCount,
    subscriptionCount: () => listeners.size,
    answerFetch(fetch) {
      const { resolve, answer } = takeFetch(fetch);
      resolve(answer);
    },
    failFetch(fetch) {
      const { level, signal, reject } = takeFetch(fetch);
      if (!signal.aborted) failedLevels.add(level);
      reject(new FetchRefused(`the fetch of ${level} was refused`));
    },
    changeRows(change) {
      replaceRows(change.levelLabel, changedRows(change));
      // A level that was never fetched is in no grid, so nobody has to be told.
      const path = pathByLevel.get(change.levelLabel);
      if (path) for (const listener of [...listeners]) listener({ path });
    },
  };
}

/** `count` orders, the first without lines and those after it with one, two, three, none and so on. */
export function createOrders(count: number): readonly RowNode[] {
  return Array.from({ length: count }, (_, i) => ({
    ...createRow(ORDERS, i),
    rowKey: String(1001 + i),
    childLevels: { lines: Array.from({ length: i % 4 }, (_, n) => ({ ...createRow("lines", n), rowKey: "abc"[n] })) },
  }));
}

const ORDERS: LevelLabel = "orders";
/** Above the numbers of the rows a level begins with. */
const FIRST_CHANGE = 100;
const labelOfLines = (orderKey: string): LevelLabel => `lines of ${orderKey}`;

function labelOf(path: LevelPath): LevelLabel {
  const orderAbove = pathEdgesOf(path).at(-1);
  return orderAbove ? labelOfLines(orderAbove.rowKey) : levelNameOf(path);
}

function createRow(level: LevelLabel, n: number): RowNode {
  const rowKey = `n${n}`;
  return level === ORDERS
    ? {
        rowKey,
        levelName: "orders",
        values: {
          number: `SO-${n}`,
          channel: "Retail",
          shipBy: "2026-12-09",
          status: "Open",
          packed: 0.5,
          total: 100,
          ...valuesAt(level, n),
        },
        childLevels: { lines: [createRow("lines", 1), createRow("lines", 2)] },
      }
    : { rowKey, levelName: "lines", values: { sku: `SKU-${n}`, price: 5, lineTotal: 50, ...valuesAt(level, n) } };
}

/** The values that rewriting a row changes. The numbers stay below a thousand, where they are drawn without a comma. */
function valuesAt(level: LevelLabel, n: number): RowNode["values"] {
  const quantity = n % 1000;
  return level === ORDERS ? { customer: `Customer ${n}`, units: quantity } : { item: `Item ${n}`, qty: quantity };
}
