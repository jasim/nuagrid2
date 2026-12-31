// Rows for the scale page: as many orders, lines, lots and columns as its address asks for.

import {
  currency,
  date,
  identifier,
  number,
  percentage,
  select,
  text,
  addExpansionControl,
  type ColumnSchema,
  type GridSchema,
  type RowNode,
} from "@nuagrid2/core/react";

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
  readonly createColumn: (id: string, name: string) => ColumnSchema;
  readonly createValue: (seed: number) => unknown;
}[] = [
  {
    createColumn: (id, name) => identifier({ id, name, width: { minimum: 132, maximum: 148 } }),
    createValue: (seed) => `SO-${seed}`,
  },
  {
    createColumn: (id, name) => text({ id, name, edit: "default", width: { minimum: 200 } }),
    createValue: (seed) => `Customer ${seed % 5000}`,
  },
  {
    createColumn: (id, name) =>
      select({ id, name, edit: "default", options: CHANNELS, width: { minimum: 124, maximum: 136 } }),
    createValue: (seed) => CHANNELS[seed % CHANNELS.length],
  },
  {
    createColumn: (id, name) => date({ id, name, edit: "default", width: { minimum: 108, maximum: 124 } }),
    createValue: (seed) => `2026-12-${10 + (seed % 18)}`,
  },
  {
    createColumn: (id, name) =>
      select({ id, name, edit: "default", options: STATUSES, width: { minimum: 124, maximum: 136 } }),
    createValue: (seed) => STATUSES[seed % STATUSES.length],
  },
  {
    createColumn: (id, name) => percentage({ id, name, edit: "default", width: { minimum: 128, maximum: 140 } }),
    createValue: (seed) => (seed % 100) / 100,
  },
  {
    createColumn: (id, name) => number({ id, name, edit: "none", width: { minimum: 76, maximum: 88 } }),
    createValue: (seed) => seed % 97,
  },
  {
    createColumn: (id, name) => currency({ id, name, edit: "none", width: { minimum: 120, maximum: 136 } }),
    createValue: (seed) => (seed * 7) % 10007,
  },
];

/** A column that takes any text, whatever else the shape has. */
export const WRITTEN_COLUMN_ID = "c1";

export function createScaleSchema({ lines, lots, columns }: Shape): GridSchema {
  const levelNames = ["orders", ...(lines ? ["lines"] : []), ...(lines && lots ? ["lots"] : [])];
  return {
    rootLevelName: "orders",
    levels: Object.fromEntries(
      levelNames.map((name, depth) => {
        const childLevels = levelNames.slice(depth + 1, depth + 2);
        const levelColumns = Array.from({ length: columns }, (_, index) => {
          const column = COLUMN_KINDS[index % COLUMN_KINDS.length].createColumn(`c${index}`, `Column ${index + 1}`);
          return index === 0 && childLevels.length > 0 ? addExpansionControl(column) : column;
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
          COLUMN_KINDS[column % COLUMN_KINDS.length].createValue(seed + column),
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
