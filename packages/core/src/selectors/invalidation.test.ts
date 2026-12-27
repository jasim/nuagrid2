import { describe, expect, it } from "vitest";
import { isTopicCovered } from "../../testing/covers";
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
    expect(isTopicCovered(joined, topics.grid())).toBe(true);
    expect(isTopicCovered(joined, topics.level(linesOf("2")))).toBe(true);
    expect(isTopicCovered(joined, topics.level(linesOf("3")))).toBe(false);
    expect(isTopicCovered(Invalidation.NONE, topics.grid())).toBe(false);
  });

  it("gives the paths of a union in the order they were named, however many are joined", () => {
    const count = 100_000;
    let joined = Invalidation.NONE;
    const levelPaths = Array.from({ length: count }, (_, index) => linesOf(String(index)));
    for (const levelPath of levelPaths)
      joined = Invalidation.union(joined, Invalidation.create([topics.level(levelPath)]));
    const named: unknown[] = [];
    Invalidation.forEachTopicPath(joined, (path) => named.push(path[1]));
    expect(named).toEqual(levelPaths);
  });
});
