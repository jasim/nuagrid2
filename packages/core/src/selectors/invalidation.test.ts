import { describe, expect, it } from "vitest";
import { covers } from "../../testing/covers";
import { LevelPath } from "../core/shared";
import { Invalidation, topicSets, topics } from "./index";

const orders = LevelPath.root("orders");
const linesOf = (key: string) => LevelPath.child(orders, key, "lines");

describe("Invalidation", () => {
  it("covers what either side of a union covers, and nothing else", () => {
    const joined = Invalidation.union(
      Invalidation.create([topics.grid()]),
      Invalidation.create([topicSets.allOfLevel(linesOf("2"))]),
    );
    expect(covers(joined, topics.grid())).toBe(true);
    expect(covers(joined, topics.level(linesOf("2")))).toBe(true);
    expect(covers(joined, topics.level(linesOf("3")))).toBe(false);
    expect(covers(Invalidation.NONE, topics.grid())).toBe(false);
  });

  it("gives the paths of a union in the order they were named, however many are joined", () => {
    const count = 100_000;
    let joined = Invalidation.NONE;
    const levels = Array.from({ length: count }, (_, index) => linesOf(String(index)));
    for (const level of levels) joined = Invalidation.union(joined, Invalidation.create([topics.level(level)]));
    const named: unknown[] = [];
    Invalidation.forEachPath(joined, (path) => named.push(path[1]));
    expect(named).toEqual(levels);
  });
});
