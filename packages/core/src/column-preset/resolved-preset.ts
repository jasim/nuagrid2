import type { ReactNode } from "react";
import type { CellActivation, CellEditBehavior, CellTextContext, ParseResult, CellRenderProps } from "../react/schema";
import type { ColumnHeaderMenuProps, ColumnHeaderProps } from "./types";
import type { ColumnPreset } from "./preset";

export type ColumnPresetValueCodec = {
  format: (value: unknown) => string;
  parse?: (text: string, context: CellTextContext) => ParseResult;
  compare: (a: unknown, b: unknown) => number;
};

export type ColumnPresetCellRenderer = {
  renderCell: (props: CellRenderProps) => ReactNode;
};

export type ColumnPresetHeaderBehavior<Meta = unknown> = {
  isSortable: boolean;
  renderColumnHeader?: (props: ColumnHeaderProps<Meta>) => ReactNode;
  renderColumnHeaderMenu?: (props: ColumnHeaderMenuProps<Meta>) => ReactNode;
};

export type ResolvedColumnPreset<Meta = unknown> = {
  preset: ColumnPreset;
  meta?: Meta;
  valueCodec: ColumnPresetValueCodec;
  cellRenderer: ColumnPresetCellRenderer;
  edit?: CellEditBehavior;
  activation?: CellActivation;
  headerBehavior: ColumnPresetHeaderBehavior<Meta>;
};

export type ResolvedColumnPresetForCell = Pick<ResolvedColumnPreset, "preset" | "valueCodec">;
