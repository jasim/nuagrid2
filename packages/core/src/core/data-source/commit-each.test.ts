import { describe, expect, it } from "vitest";
import { LevelPath, type CommitOperation } from "../shared";
import { commitEach } from "./index";

describe("commitEach", () => {
  it("saves one change after another, and a save that throws leaves the outcome of the others known", async () => {
    const orders = LevelPath.root("orders");
    const remove = (rowKey: string): CommitOperation => ({ kind: "remove", rowKey });
    const offline = new Error("offline");
    const calls: string[] = [];
    const commit = commitEach(async (path, operation) => {
      const { rowKey } = operation as Extract<CommitOperation, { kind: "remove" }>;
      calls.push(`begin ${rowKey}`);
      await Promise.resolve();
      calls.push(`end ${rowKey}`);
      expect(path).toBe(orders);
      if (rowKey === "2") throw offline;
      return rowKey === "3" ? { kind: "refused", reason: "shipped" } : { kind: "saved" };
    });

    expect(await commit(orders, ["1", "2", "3", "4"].map(remove))).toEqual([
      { kind: "saved" },
      { kind: "unclear", reason: offline },
      { kind: "refused", reason: "shipped" },
      { kind: "saved" },
    ]);
    expect(calls).toEqual(["1", "2", "3", "4"].flatMap((rowKey) => [`begin ${rowKey}`, `end ${rowKey}`]));
  });
});
