import { describe, expect, it } from "vitest";
import {
  childPath,
  pathDepth,
  pathLevelName,
  pathParent,
  rootPath,
  serializePath,
} from "./identity";
import { RowId } from "./index";
import { namespaceFor, ROW_NAMESPACES } from "./row-kind";

// Concrete examples and error contracts for the identity core. The algebraic
// laws are in identity.fc.test.ts (`pnpm test:fc`); this file pins the few
// behaviours an implementation could break while still satisfying them.

describe("LevelPath", () => {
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
    expect(serializePath(popped!.parent)).toBe(serializePath(orders));
    expect(pathParent(popped!.parent)?.parent).toEqual(root);
  });

  it("rejects an empty row key", () => {
    expect(() => childPath(rootPath("region"), "", "orders")).toThrow(
      /empty rowKey/,
    );
  });
});

describe("RowId", () => {
  it("keeps the exact path, namespace and row key it was made from", () => {
    const path = childPath(rootPath("region"), "north", "orders");
    const id = RowId.create(path, "summary", "subtotal-q1");

    expect(RowId.rowPath(id)).toBe(path);
    expect(RowId.rowNamespace(id)).toBe("summary");
    expect(RowId.rowKey(id)).toBe("subtotal-q1");
  });

  it("distinguishes every row namespace for the same path and row key", () => {
    const path = rootPath("region");
    const ids = ROW_NAMESPACES.map((ns) => RowId.create(path, ns, "north"));

    ids.forEach((id, i) => expect(RowId.rowNamespace(id)).toBe(ROW_NAMESPACES[i]));
    expect(new Set(ids.map(RowId.serialize)).size).toBe(ROW_NAMESPACES.length);
  });

  it("shares the entity namespace across record, draft, and computed-record", () => {
    const path = rootPath("accounts");
    const entityId = RowId.createEntityRowId(path, "acc-1");

    for (const kind of ["record", "draft", "computed-record"] as const) {
      const id = RowId.create(path, namespaceFor(kind), "acc-1");
      expect(RowId.serialize(id)).toBe(RowId.serialize(entityId));
      expect(RowId.rowNamespace(id)).toBe("entity");
    }
  });

  it("rejects an empty row key", () => {
    expect(() => RowId.create(rootPath("region"), "entity", "")).toThrow(
      /empty rowKey/,
    );
  });
});
