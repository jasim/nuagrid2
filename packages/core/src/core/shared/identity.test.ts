import { describe, expect, it } from "vitest";
import { LevelPath, RowId } from "./index";
import { namespaceFor, ROW_NAMESPACES } from "./row-kind";

// Concrete examples and error contracts for the identity core. The algebraic
// laws are in identity.fc.test.ts (`pnpm test:fc`); this file pins the few
// behaviours an implementation could break while still satisfying them.

describe("LevelPath", () => {
  it("starts at a root level with no parent", () => {
    const path = LevelPath.root("region");
    expect(LevelPath.levelName(path)).toBe("region");
    expect(LevelPath.depth(path)).toBe(0);
    expect(LevelPath.parent(path)).toBeNull();
  });

  it("pops the last edge only, even when row keys repeat", () => {
    const root = LevelPath.root("region");
    const orders = LevelPath.child(root, "north", "orders");
    const lines = LevelPath.child(orders, "north", "order-lines");

    expect(LevelPath.levelName(orders)).toBe("orders");
    expect(LevelPath.depth(lines)).toBe(2);

    const popped = LevelPath.parent(lines);
    expect(popped).toEqual({
      parentPath: orders,
      parentRowKey: "north",
      childLevelName: "order-lines",
    });
    expect(LevelPath.serialize(popped!.parentPath)).toBe(LevelPath.serialize(orders));
    expect(LevelPath.parent(popped!.parentPath)?.parentPath).toEqual(root);
  });

  it("rejects an empty row key", () => {
    expect(() => LevelPath.child(LevelPath.root("region"), "", "orders")).toThrow(/empty rowKey/);
  });
});

describe("RowId", () => {
  it("keeps the row key it was made from", () => {
    const path = LevelPath.child(LevelPath.root("region"), "north", "orders");
    const id = RowId.create(path, "summary", "subtotal-q1");

    expect(RowId.rowKey(id)).toBe("subtotal-q1");
  });

  it("distinguishes every row namespace for the same path and row key", () => {
    const path = LevelPath.root("region");
    const ids = ROW_NAMESPACES.map((namespace) => RowId.create(path, namespace, "north"));

    expect(new Set(ids.map(RowId.serialize)).size).toBe(ROW_NAMESPACES.length);
  });

  it("shares the entity namespace across record, draft, and computed-record", () => {
    const path = LevelPath.root("accounts");
    const entityId = RowId.createForEntity(path, "acc-1");

    for (const kind of ["record", "draft", "computed-record"] as const) {
      const id = RowId.create(path, namespaceFor(kind), "acc-1");
      expect(RowId.serialize(id)).toBe(RowId.serialize(entityId));
    }
  });

  it("rejects an empty row key", () => {
    expect(() => RowId.create(LevelPath.root("region"), "entity", "")).toThrow(/empty rowKey/);
  });

  it("names a level's master row: the customer whose orders it lists, and none for the root", () => {
    const customers = LevelPath.root("customers");
    const acmeOrders = LevelPath.child(customers, "acme", "orders");
    const order7Lines = LevelPath.child(acmeOrders, "order-7", "lines");

    expect(RowId.masterOf(customers)).toBeNull();
    expect(RowId.masterOf(acmeOrders)).toBe(RowId.create(customers, "entity", "acme"));
    expect(RowId.masterOf(order7Lines)).toBe(RowId.create(acmeOrders, "entity", "order-7"));
  });
});
