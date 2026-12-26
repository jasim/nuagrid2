import { describe, expect, it } from "vitest";
import type { DataSource } from "../core/data-source";
import type { EffectResultOf } from "../core/effects";
import { createDraftKey, LevelPath, type CommitOperation, type RowNode } from "../core/shared";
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

describe("asking a data source to save", () => {
  it("reports what it answered, at once or later", async () => {
    const results = [
      { status: "saved", value: { node: order } },
      { status: "refused", reason: "too low" },
      { status: "unclear", reason: undefined },
    ];
    const ops = [insert, setTotal("1"), setTotal("2")];
    for (const commit of [() => results, () => Promise.resolve(results)]) {
      expect(await reportOf(ops, commit)).toEqual([{ kind: "commitAnswered", results }]);
    }
  });

  it("reports each save as unclear, with the error as the reason, when the call is rejected", async () => {
    const offline = new Error("offline");
    const unclear = { status: "unclear", reason: offline };
    expect(await reportOf([setTotal("1"), setTotal("2")], () => Promise.reject(offline))).toEqual([
      { kind: "commitAnswered", results: [unclear, unclear] },
    ]);
  });

  it.each([
    ["is no list", undefined, /list of results, got nothing/],
    ["has a result too few", [{ status: "saved" }], /expected 2 results, .*got 1/],
    [
      "has a result too many",
      [{ status: "saved" }, { status: "saved" }, { status: "saved" }],
      /expected 2 results, .*got 3/,
    ],
    ["has a result that is nothing", [{ status: "saved" }, null], /status of result 1 .*got nothing/],
    [
      "has a status there is none of",
      [{ status: "fulfilled" }, { status: "saved" }],
      /status of result 0 .*got "fulfilled"/,
    ],
    [
      "says a new row is saved and leaves it out",
      [{ status: "saved" }, { status: "saved", value: {} }],
      /result 1 .*does not have the saved row/,
    ],
    [
      "gives a saved new row a key that only the grid gives",
      [{ status: "saved" }, { status: "saved", value: { node: { ...order, rowKey: createDraftKey(1) } } }],
      /saved row of result 1 .*grid keeps keys of this form/,
    ],
  ])("reports each save as unclear, and what is wrong, when the answer %s", async (_what, answer, message) => {
    for (const commit of [() => answer, () => Promise.resolve(answer)]) {
      const [report, ...others] = await reportOf([setTotal("1"), insert], commit);
      expect(others).toEqual([]);
      const { problem } = report!;
      expect(problem?.message).toMatch(message);
      expect(report!.results).toEqual([
        { status: "unclear", reason: problem },
        { status: "unclear", reason: problem },
      ]);
    }
  });
});
