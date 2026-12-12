import { describe, expect, it } from "vitest";
import {
  childPath,
  makeRowId,
  pathDepth,
  pathKey,
  pathLevelName,
  pathParent,
  rootPath,
  rowIdKey,
  rowKey,
  rowKind,
  rowPath,
} from "./identity";
import { levelRowKinds } from "./level-row-kind";

// Concrete examples and error contracts for the identity core. The algebraic
// laws are in identity.fc.test.ts (`pnpm test:fc`); this file pins the few
// behaviours an implementation could break while still satisfying them.

describe("GridPath", () => {
  it("starts at a root level with no parent", () => {
    const path = rootPath("region");
    expect(pathLevelName(path)).toBe("region");
    expect(pathDepth(path)).toBe(0);
    expect(pathParent(path)).toBeNull();
  });

  it("pops the last edge only, even when row keys repeat", () => {
    const root = rootPath("region");
    const orders = childPath(root, "north", "orders");
    const lines = childPath(orders, "north", "order-lines");

    expect(pathLevelName(orders)).toBe("orders");
    expect(pathDepth(lines)).toBe(2);

    const popped = pathParent(lines);
    expect(popped).toEqual({
      parent: orders,
      parentRowKey: "north",
      childLevelName: "order-lines",
    });
    expect(pathKey(popped!.parent)).toBe(pathKey(orders));
    expect(pathParent(popped!.parent)?.parent).toEqual(root);
  });

  it("rejects an empty row key", () => {
    expect(() => childPath(rootPath("region"), "", "orders")).toThrow(
      /empty rowKey/,
    );
  });
});

describe("RowId", () => {
  it("keeps the exact path, kind and row key it was made from", () => {
    const path = childPath(rootPath("region"), "north", "orders");
    const id = makeRowId(path, "rollup", "north");

    expect(rowPath(id)).toBe(path);
    expect(rowKind(id)).toBe("rollup");
    expect(rowKey(id)).toBe("north");
  });

  it("distinguishes every level kind for the same path and row key", () => {
    const path = rootPath("region");
    const ids = levelRowKinds.map((kind) => makeRowId(path, kind, "north"));

    ids.forEach((id, i) => expect(rowKind(id)).toBe(levelRowKinds[i]));
    expect(new Set(ids.map(rowIdKey)).size).toBe(levelRowKinds.length);
  });

  it("rejects an empty row key", () => {
    expect(() => makeRowId(rootPath("region"), "data", "")).toThrow(
      /empty rowKey/,
    );
  });
});
