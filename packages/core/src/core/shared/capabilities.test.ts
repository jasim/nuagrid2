import { describe, expect, it } from "vitest";
import {
  canActivateRow,
  capabilitiesFor,
  capabilitiesOf,
  type RowCapabilities,
} from "./capabilities";
import { makeRowId, rootPath } from "./identity";
import type { LevelRow } from "./level-row";
import { namespaceFor, rowKinds, type RowKind } from "./row-kind";
import { cellActivationOf, type CellActivation } from "./schema";

describe("row ontology & capabilities", () => {
  it("matches the six-kind capability matrix from docs/row-ontology.md", () => {
    const expected: Record<RowKind, RowCapabilities> = {
      record: {
        cursor: "cell-and-row",
        selectable: true,
        editing: "source",
        expandable: "toggle",
        summable: true,
        cellActions: true,
      },
      draft: {
        cursor: "cell-and-row",
        selectable: true,
        editing: "draft",
        expandable: "none",
        summable: true,
        cellActions: true,
      },
      "computed-record": {
        cursor: "cell-and-row",
        selectable: true,
        editing: "none",
        expandable: "toggle",
        summable: false,
        cellActions: false,
      },
      "group-header": {
        cursor: "cell-and-row",
        selectable: false,
        editing: "none",
        expandable: "row",
        summable: false,
        cellActions: false,
      },
      summary: {
        cursor: "cell",
        selectable: false,
        editing: "none",
        expandable: "none",
        summable: false,
        cellActions: false,
      },
      chrome: {
        cursor: "none",
        selectable: false,
        editing: "none",
        expandable: "none",
        summable: false,
        cellActions: false,
      },
    };

    for (const kind of rowKinds) {
      expect(capabilitiesFor(kind)).toEqual(expected[kind]);
    }
  });

  it("maintains a bijection between RowKind and RowCapabilities tuples", () => {
    const profiles = rowKinds.map((kind) => JSON.stringify(capabilitiesFor(kind)));
    expect(new Set(profiles).size).toBe(rowKinds.length);
  });

  it("maps every RowKind to its identity RowNamespace", () => {
    expect(namespaceFor("record")).toBe("entity");
    expect(namespaceFor("draft")).toBe("entity");
    expect(namespaceFor("computed-record")).toBe("entity");
    expect(namespaceFor("group-header")).toBe("group");
    expect(namespaceFor("summary")).toBe("summary");
    expect(namespaceFor("chrome")).toBe("chrome");
  });

  it("derives row activation for persisted entities only", () => {
    expect(canActivateRow(capabilitiesFor("record"))).toBe(true);
    expect(canActivateRow(capabilitiesFor("computed-record"))).toBe(true);
    expect(canActivateRow(capabilitiesFor("draft"))).toBe(false);
    expect(canActivateRow(capabilitiesFor("group-header"))).toBe(false);
    expect(canActivateRow(capabilitiesFor("summary"))).toBe(false);
    expect(canActivateRow(capabilitiesFor("chrome"))).toBe(false);
  });

  it("gates column cellActivationOf via capabilities.cellActions", () => {
    const path = rootPath("orders");
    const activation: CellActivation = {
      startsOn: ["click"],
      describe: "Open",
      run: () => {},
    };

    const makeStubRow = (kind: RowKind): LevelRow => {
      const id = makeRowId(path, namespaceFor(kind), "r1");
      const base = {
        id,
        selectable: capabilitiesFor(kind).selectable,
        columns: {},
      };
      switch (kind) {
        case "record":
        case "computed-record":
        case "summary":
          return {
            ...base,
            kind,
            source: { rowKey: "r1", levelName: "orders", columns: {} },
          };
        case "draft":
          return {
            ...base,
            kind,
            source: { rowKey: "r1", columns: {}, state: { kind: "editing" } },
          };
        case "group-header":
          return {
            ...base,
            kind,
            group: {
              colId: "status",
              key: "open",
              label: "Open",
              count: 1,
            },
            tree: {
              depth: 0,
              parentId: null,
              childCount: 1,
              expanded: true,
              positionInSet: 1,
              setSize: 1,
              context: false,
            },
          };
        case "chrome":
          return {
            ...base,
            kind,
            source: { rowKey: "r1", columns: {} },
          };
      }
    };

    for (const kind of rowKinds) {
      const row = makeStubRow(kind);
      expect(capabilitiesOf(row)).toEqual(capabilitiesFor(kind));
      const resolved = cellActivationOf(row, { activation });
      expect(resolved).toBe(
        capabilitiesFor(kind).cellActions ? activation : undefined,
      );
    }
  });

  it("rejects unknown kinds at runtime", () => {
    expect(() => capabilitiesFor("phantom" as RowKind)).toThrow(/unhandled kind/);
    expect(() => namespaceFor("phantom" as RowKind)).toThrow(/unhandled kind/);
    expect(() => capabilitiesFor("toString" as RowKind)).toThrow(/unhandled kind/);
    expect(() => namespaceFor("toString" as RowKind)).toThrow(/unhandled kind/);
  });
});
