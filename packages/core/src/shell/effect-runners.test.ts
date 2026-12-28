import { describe, expect, it } from "vitest";
import type { DataSource, FetchAnswer } from "../core/data-source";
import type { EffectResultOf } from "../core/effects";
import { createDraftKey, LevelPath, type CommitOperation, type Query, type RowNode } from "../core/shared";
import { createDataSourceEffectRunners } from "./effect-runners";

const orders = LevelPath.root("orders");
const setTotal = (rowKey: string): CommitOperation => ({
  kind: "set",
  rowKey,
  colId: "total",
  value: 20,
  valuesBefore: { total: 10 },
});
const order: RowNode = { rowKey: "902", levelName: "orders", values: { total: 0 } };
const insert: CommitOperation = { kind: "insert", values: { total: 0 } };

/** What the runner of a commit of `operations` reports, once `commit` has answered. */
async function reportOf(
  operations: readonly CommitOperation[],
  commit: () => unknown,
): Promise<readonly EffectResultOf["commit"][]> {
  const reports: EffectResultOf["commit"][] = [];
  const dataSource = { fetch: () => ({ nodes: [] }), commit } as DataSource;
  createDataSourceEffectRunners(dataSource).commit({ kind: "commit", path: orders, stamp: 1, operations }, (result) =>
    reports.push(result),
  );
  await new Promise((resolve) => setTimeout(resolve));
  return reports;
}

describe("asking a data source for rows", () => {
  const query: Query = { sort: [{ colId: "total", direction: "descending" }], region: "north" };
  const page = { number: 3 };

  /** What `fetch` was asked, and what the runner reports, once `fetch` has answered with `answer`. */
  async function runFetch(answer: FetchAnswer | Promise<FetchAnswer>) {
    const requests: unknown[] = [];
    const reports: EffectResultOf["fetch"][] = [];
    const dataSource: DataSource = {
      fetch(request) {
        requests.push(request);
        return answer;
      },
    };
    createDataSourceEffectRunners(dataSource).fetch({ kind: "fetch", path: orders, stamp: 1, query, page }, (result) =>
      reports.push(result),
    );
    await new Promise((resolve) => setTimeout(resolve));
    return { requests, reports };
  }

  it("asks with the level's query and page, and reports the page answered with the rows, at once or later", async () => {
    const answer: FetchAnswer = { nodes: [order], page: { number: 3, isLast: false, pageCount: 12 } };
    for (const answered of [answer, Promise.resolve(answer)]) {
      const { requests, reports } = await runFetch(answered);
      expect(requests).toEqual([{ path: orders, query, page }]);
      expect(reports).toEqual([{ kind: "rowsFetched", ...answer }]);
    }
  });

  it("reports no page when the answer has none", async () => {
    const { reports } = await runFetch({ nodes: [order] });
    expect(reports).toEqual([{ kind: "rowsFetched", nodes: [order], page: undefined }]);
  });
});

describe("asking a data source to save", () => {
  it("reports what it answered, at once or later", async () => {
    const results = [
      { kind: "saved", value: { node: order } },
      { kind: "refused", reason: "too low" },
      { kind: "unclear", reason: undefined },
    ];
    const operations = [insert, setTotal("1"), setTotal("2")];
    for (const commit of [() => results, () => Promise.resolve(results)]) {
      expect(await reportOf(operations, commit)).toEqual([{ kind: "commitAnswered", results }]);
    }
  });

  it("reports each save as unclear, with the error as the reason, when the call is rejected", async () => {
    const offline = new Error("offline");
    const unclear = { kind: "unclear", reason: offline };
    expect(await reportOf([setTotal("1"), setTotal("2")], () => Promise.reject(offline))).toEqual([
      { kind: "commitAnswered", results: [unclear, unclear] },
    ]);
  });

  it.each([
    ["is no list", undefined, /list of results, got nothing/],
    ["has a result too few", [{ kind: "saved" }], /expected 2 results, .*got 1/],
    ["has a result too many", [{ kind: "saved" }, { kind: "saved" }, { kind: "saved" }], /expected 2 results, .*got 3/],
    ["has a result that is nothing", [{ kind: "saved" }, null], /kind of result 1 .*got nothing/],
    ["has a kind there is none of", [{ kind: "fulfilled" }, { kind: "saved" }], /kind of result 0 .*got "fulfilled"/],
    [
      "says a new row is saved and leaves it out",
      [{ kind: "saved" }, { kind: "saved", value: {} }],
      /result 1 .*does not have the saved row/,
    ],
    [
      "gives a saved new row a key that only the grid gives",
      [{ kind: "saved" }, { kind: "saved", value: { node: { ...order, rowKey: createDraftKey(1) } } }],
      /saved row of result 1 .*grid keeps keys of this form/,
    ],
  ])("reports each save as unclear, and what is wrong, when the answer %s", async (_what, answer, message) => {
    for (const commit of [() => answer, () => Promise.resolve(answer)]) {
      const [report, ...others] = await reportOf([setTotal("1"), insert], commit);
      expect(others).toEqual([]);
      const { error } = report!;
      expect(error?.message).toMatch(message);
      expect(report!.results).toEqual([
        { kind: "unclear", reason: error },
        { kind: "unclear", reason: error },
      ]);
    }
  });
});
