import { describe, expect, it } from "vitest";
import { covers } from "../../testing/covers";
import { Invalidation, topicSets, topics } from "./index";

describe("Invalidation", () => {
  it("covers what either side of a union covers, and nothing else", () => {
    const joined = Invalidation.union(Invalidation.of([topics.grid()]), Invalidation.of([topicSets.allOfLevel(2)]));
    expect(covers(joined, topics.grid())).toBe(true);
    expect(covers(joined, topics.level(2))).toBe(true);
    expect(covers(joined, topics.level(3))).toBe(false);
    expect(covers(Invalidation.none, topics.grid())).toBe(false);
  });

  it("gives the paths of a union in the order they were named, however many are joined", () => {
    const count = 100_000;
    let joined = Invalidation.none;
    for (let levelId = 0; levelId < count; levelId++) joined = Invalidation.union(joined, Invalidation.of([topics.level(levelId)]));
    const levelIds: unknown[] = [];
    Invalidation.forEachPath(joined, (path) => levelIds.push(path[1]));
    expect(levelIds).toEqual(Array.from({ length: count }, (_, levelId) => levelId));
  });
});
