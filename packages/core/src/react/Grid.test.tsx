// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Grid,
  currency,
  identifier,
  number,
  text,
  withRowExpansionColumn,
  type GridSchema,
  type TreeNode,
} from "./index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const schema: GridSchema = {
  rootLevel: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: {},
      columns: [
        withRowExpansionColumn(
          identifier({ id: "number", name: "Order", width: { min: 132, max: 148 } }),
        ),
        text({ id: "customer", name: "Customer", width: { min: 200 } }),
        currency({ id: "total", name: "Total", edit: "none", width: { min: 120, max: 136 } }),
      ],
    },
    lines: {
      name: "lines",
      rowHeaderColumn: "none",
      childLevels: [],
      options: {},
      columns: [
        identifier({ id: "sku", name: "SKU", width: { min: 124, max: 136 } }),
        text({ id: "item", name: "Line item", width: { min: 236, max: 308 } }),
        number({ id: "qty", name: "Qty", width: { min: 76, max: 88 } }),
      ],
    },
  },
};

const data: TreeNode[] = [
  {
    rowKey: "1001",
    levelName: "orders",
    columns: { number: "SO-1001", customer: "Northwind Cafe", total: 529 },
    children: {
      lines: [
        { rowKey: "a", levelName: "lines", columns: { sku: "BEAN-GUJI", item: "Ethiopia Guji, 1 kg", qty: 6 } },
        { rowKey: "b", levelName: "lines", columns: { sku: "BEAN-HUI", item: "Colombia Huila, 1 kg", qty: 4 } },
      ],
    },
  },
];

describe("Plain React Grid renderer", () => {
  it("renders root and nested levels using column presets", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));

    const rootGrid = document.querySelector('[data-testid="grid"]');
    expect(rootGrid).not.toBeNull();
    expect(rootGrid?.textContent).toContain("SO-1001");
    expect(rootGrid?.textContent).toContain("Northwind Cafe");
    expect(rootGrid?.textContent).toContain("BEAN-GUJI");
    expect(rootGrid?.textContent).toContain("Colombia Huila, 1 kg");
  });

  it("toggles nested child rows via the expansion chevron", () => {
    act(() => root.render(<Grid schema={schema} data={data} />));

    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
    const chevron = document.querySelector<HTMLButtonElement>(
      '[data-grid-part="expand-chevron"]',
    );
    expect(chevron).not.toBeNull();

    act(() => chevron?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(0);

    act(() => chevron?.click());
    expect(document.querySelectorAll('[data-grid-level="lines"]').length).toBe(1);
  });
});
