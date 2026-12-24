// Rows for the scale page: as many orders, lines, lots and columns as its address asks for.

import {
  currency,
  date,
  identifier,
  number,
  percentage,
  select,
  text,
  withDetailsExpansionControl,
  type ColumnSchema,
  type GridSchema,
  type RowNode,
} from "@strata/core/react";

export type Shape = {
  readonly orders: number;
  /** Under each order. */
  readonly lines: number;
  /** Under each line. */
  readonly lots: number;
  /** Of every level. */
  readonly columns: number;
};

const CHANNELS = ["Wholesale", "Retail", "Online"];
const STATUSES = ["Open", "Packed", "Shipped", "On hold"];

/** The kinds of the playground's columns, which a wide grid repeats. */
const COLUMN_KINDS: readonly {
  readonly column: (id: string, name: string) => ColumnSchema;
  readonly value: (seed: number) => unknown;
}[] = [
  {
    column: (id, name) => identifier({ id, name, width: { min: 132, max: 148 } }),
    value: (seed) => `SO-${seed}`,
  },
  {
    column: (id, name) => text({ id, name, edit: "default", width: { min: 200 } }),
    value: (seed) => `Customer ${seed % 5000}`,
  },
  {
    column: (id, name) => select({ id, name, edit: "default", options: CHANNELS, width: { min: 124, max: 136 } }),
    value: (seed) => CHANNELS[seed % CHANNELS.length],
  },
  {
    column: (id, name) => date({ id, name, edit: "default", width: { min: 108, max: 124 } }),
    value: (seed) => `2026-12-${10 + (seed % 18)}`,
  },
  {
    column: (id, name) => select({ id, name, edit: "default", options: STATUSES, width: { min: 124, max: 136 } }),
    value: (seed) => STATUSES[seed % STATUSES.length],
  },
  {
    column: (id, name) => percentage({ id, name, edit: "default", width: { min: 128, max: 140 } }),
    value: (seed) => (seed % 100) / 100,
  },
  {
    column: (id, name) => number({ id, name, edit: "none", width: { min: 76, max: 88 } }),
    value: (seed) => seed % 97,
  },
  {
    column: (id, name) => currency({ id, name, edit: "none", width: { min: 120, max: 136 } }),
    value: (seed) => (seed * 7) % 10007,
  },
];

/** A column that takes any text, whatever else the shape has. */
export const WRITTEN_COLUMN = "c1";

export function createScaleSchema({ lines, lots, columns }: Shape): GridSchema {
  const levelNames = ["orders", ...(lines ? ["lines"] : []), ...(lines && lots ? ["lots"] : [])];
  return {
    rootLevelName: "orders",
    levels: Object.fromEntries(
      levelNames.map((name, depth) => {
        const childLevels = levelNames.slice(depth + 1, depth + 2);
        const levelColumns = Array.from({ length: columns }, (_, index) => {
          const column = COLUMN_KINDS[index % COLUMN_KINDS.length].column(`c${index}`, `Column ${index + 1}`);
          return index === 0 && childLevels.length > 0 ? withDetailsExpansionControl(column) : column;
        });
        return [name, { name, rowHeaderColumn: "none", childLevels, options: {}, columns: levelColumns }];
      }),
    ),
  };
}

export function createScaleRows({ orders, lines, lots, columns }: Shape): RowNode[] {
  const createLevel = (
    levelName: string,
    rowCount: number,
    firstSeed: number,
    below?: (seed: number) => NonNullable<RowNode["childLevels"]>,
  ): RowNode[] =>
    Array.from({ length: rowCount }, (_, index) => {
      const seed = firstSeed + index;
      const values = Object.fromEntries(
        Array.from({ length: columns }, (_, column) => [
          `c${column}`,
          COLUMN_KINDS[column % COLUMN_KINDS.length].value(seed + column),
        ]),
      );
      return { rowKey: `r${index}`, levelName, values, ...(below && { childLevels: below(seed) }) };
    });
  const lotsBelow = lots ? (line: number) => ({ lots: createLevel("lots", lots, line * lots) }) : undefined;
  const linesBelow = lines
    ? (order: number) => ({ lines: createLevel("lines", lines, order * lines, lotsBelow) })
    : undefined;
  return createLevel("orders", orders, 0, linesBelow);
}

export function countRows({ orders, lines, lots }: Shape): number {
  return orders * (1 + lines * (1 + lots));
}
