import type { LevelRow } from "../core/shared";
import type {
  CellRenderProps,
  CellTextContext,
  ColumnSchema,
  ParseResult,
  GridColumnCopy,
  GridColumnCopyBehavior,
} from "../react/schema";
import { compareByText, defaultsFor } from "./defaults";
import {
  formatLookupChoice,
  formatSelectChoice,
  parseLookupChoice,
  parseSelectChoice,
} from "./choice";
import { normalizeOptions } from "./lookup";
import {
  GRID_RESOLVED_COLUMN_PRESET,
  isLookupPreset,
  isSelectPreset,
  columnKind,
  columnMeta,
  columnParser,
  columnPresetOf,
  resolvedPreset,
  columnWidth,
  type ColumnPreset,
} from "./preset";
import type { ResolvedColumnPreset } from "./resolved-preset";
import { renderWithResolvedPreset } from "./render";
import { TimestampEditor } from "./editors/TimestampEditor";
import { templateColumns, trackForColumn } from "./width";
import type {
  ColumnPresetKind,
  ColumnPresetOptions,
  DateColumnOptions,
  LookupColumnOptions,
  NumberColumnOptions,
  SelectColumnOptions,
  TextColumnOptions,
} from "./types";
import type { ColumnGroupBehavior } from "../react/schema";
import { temporalGroupKey } from "./temporal";
import { displayTimeZone } from "./display-zone";
import { createColumnFilter, type ColumnFilter } from "../core/filter/column";
import type { FilterValue } from "../core/filter/model";

type ColumnWithResolvedPreset<TMeta = unknown> = ColumnSchema & {
  [GRID_RESOLVED_COLUMN_PRESET]?: ResolvedColumnPreset<TMeta>;
};

export function identifier<TMeta = unknown>(
  options: ColumnPresetOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "identifier" });
}

export function text<TMeta = unknown>(
  options: TextColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "text" });
}

export function number<TMeta = unknown>(
  options: NumberColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "number" });
}

export function currency<TMeta = unknown>(
  options: NumberColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "currency" });
}

export function percentage<TMeta = unknown>(
  options: NumberColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "percentage" });
}

/**
 * A date or timestamp column, written on the wall clock the page publishes
 * with `setDisplayTimeZone` — see `display-zone.ts` for why the column does
 * not carry a zone of its own.
 */
export function date<TMeta = unknown>(
  options: DateColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "date" });
}

export function timestamp<TMeta = unknown>(
  options: DateColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "timestamp" });
}

export function boolean<TMeta = unknown>(
  options: ColumnPresetOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "boolean" });
}

export function select<TMeta = unknown>(
  options: SelectColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "select" });
}

export function lookupValue<TMeta = unknown>(
  options: LookupColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "lookupValue" });
}

export function foreignKey<TMeta = unknown>(
  options: LookupColumnOptions<TMeta>,
): ColumnSchema {
  return column<TMeta>({ ...options, kind: "foreignKey" });
}

export function column<TMeta = unknown>(
  options: ColumnPresetOptions<TMeta>,
): ColumnSchema {
  return createColumn(options);
}

function createColumn<TMeta>(
  options: ColumnPresetOptions<TMeta>,
): ColumnSchema {
  const columnPreset = normalizePreset(options);
  const resolvedColumnPreset = resolveColumnPreset(options, columnPreset);
  const copy =
    options.copy ?? defaultCopyBehavior(columnPreset, resolvedColumnPreset);
  const defaults = defaultsFor(columnPreset.kind);
  const out: ColumnWithResolvedPreset<TMeta> = {
    id: options.id,
    name: options.name,
    compare: resolvedColumnPreset.valueCodec.compare,
    renderCell: resolvedColumnPreset.cellView.renderCell,
    align: columnPreset.layout.align,
    edit: resolvedColumnPreset.edit,
    ...(options.disableBackspaceCellClear
      ? { disableBackspaceCellClear: true as const }
      : {}),
    activation: resolvedColumnPreset.activation,
    meta: options.meta,
    ...(copy ? { copy } : {}),
    groupable: options.groupable ?? defaults.groupable,
    group: presetGroup(options, columnPreset, resolvedColumnPreset),
    ...(options.aggregate ? { aggregate: options.aggregate } : {}),
    ...presetFilter(options, columnPreset, resolvedColumnPreset),
    [GRID_RESOLVED_COLUMN_PRESET]: resolvedColumnPreset,
  };
  return out;
}

// The column's filter: the type its kind gives, or the option's `type`, with
// the option's operators. A choice column filters by its options (a lookup
// column's values come from its lookup); cells read as the column writes them.
function presetFilter<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  columnPreset: ColumnPreset,
  resolvedColumnPreset: ResolvedColumnPreset<TMeta>,
): { filter?: ColumnFilter } {
  if (options.filter === false) return {};
  const option = options.filter ?? {};
  const type = option.type ?? defaultsFor(columnPreset.kind).filterType;
  if (type === undefined) return {};
  const choices = isSelectPreset(columnPreset)
    ? columnPreset.select.options.map((choice) => ({
        value: choice.value as FilterValue,
        label: choice.label,
      }))
    : undefined;
  return {
    filter: createColumnFilter({
      type,
      ops: option.ops,
      text: resolvedColumnPreset.valueCodec.format,
      choices,
      lookupKey: option.lookupKey,
      label: `Column "${options.id}"`,
    }),
  };
}

// A group row labels its key as the column's cells write a value: a choice's
// label, a lookup's display text, a formatted number or date. A date or
// timestamp column groups by a calendar unit, the day unless `groupBy` says
// otherwise; its keys (`2024-03`, `2024-Q1`) order as text, which is the
// column's own compare. A host's own `group.key` makes keys the preset knows
// nothing about, so the preset then adds neither a label nor an order.
function presetGroup<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  columnPreset: ColumnPreset,
  resolvedColumnPreset: ResolvedColumnPreset<TMeta>,
): ColumnGroupBehavior {
  if (options.group?.key) return options.group;
  const format = (groupKey: unknown) =>
    resolvedColumnPreset.valueCodec.format(groupKey);
  if (columnPreset.kind !== "date" && columnPreset.kind !== "timestamp") {
    return { ...options.group, label: options.group?.label ?? format };
  }
  const unit = (options as DateColumnOptions<TMeta>).groupBy ?? "day";
  return {
    key: (value: unknown) => temporalGroupKey(value, unit, displayTimeZone()),
    label: options.group?.label ?? format,
    compare: options.group?.compare ?? resolvedColumnPreset.valueCodec.compare,
  };
}

function normalizePreset<TMeta>(
  options: ColumnPresetOptions<TMeta>,
): ColumnPreset {
  const columnKind = (options.kind ?? "text") as ColumnPresetKind;
  const defaults = defaultsFor(columnKind);
  const base = {
    layout: {
      align: options.align ?? defaults.align,
      width: options.width ?? defaults.width,
    },
  };

  switch (columnKind) {
    case "identifier":
      return { ...base, kind: "identifier" };
    case "number":
      return {
        ...base,
        kind: "number",
        number: numberDisplay(options as NumberColumnOptions<TMeta>),
      };
    case "currency":
      return {
        ...base,
        kind: "currency",
        currency: numberDisplay(options as NumberColumnOptions<TMeta>),
      };
    case "percentage":
      return {
        ...base,
        kind: "percentage",
        percentage: numberDisplay(options as NumberColumnOptions<TMeta>),
      };
    case "date":
      return { ...base, kind: "date" };
    case "timestamp":
      return { ...base, kind: "timestamp" };
    case "boolean":
      return { ...base, kind: "boolean" };
    case "select":
      return {
        ...base,
        kind: "select",
        select: {
          options: normalizeOptions(
            (options as SelectColumnOptions<TMeta>).options ?? [],
          ),
        },
      };
    case "lookupValue":
      return {
        ...base,
        kind: "lookupValue",
        lookup: {
          valueLookup: (options as LookupColumnOptions<TMeta>).valueLookup,
          searchLookup: (options as LookupColumnOptions<TMeta>).searchLookup,
        },
        renderEntry: (options as LookupColumnOptions<TMeta>).renderEntry,
        lookupForRow: (options as LookupColumnOptions<TMeta>).lookupForRow,
      };
    case "foreignKey":
      return {
        ...base,
        kind: "foreignKey",
        lookup: {
          valueLookup: (options as LookupColumnOptions<TMeta>).valueLookup,
          searchLookup: (options as LookupColumnOptions<TMeta>).searchLookup,
        },
        renderEntry: (options as LookupColumnOptions<TMeta>).renderEntry,
        lookupForRow: (options as LookupColumnOptions<TMeta>).lookupForRow,
      };
    case "text":
      return {
        ...base,
        kind: "text",
        text: {
          display: (options as TextColumnOptions<TMeta>).display,
        },
      };
    default:
      return {
        ...base,
        kind: columnKind,
      } as ColumnPreset;
  }
}

function resolveColumnPreset<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  columnPreset: ColumnPreset,
): ResolvedColumnPreset<TMeta> {
  const defaults = defaultsFor(columnPreset.kind);
  let resolvedColumnPreset: ResolvedColumnPreset<TMeta>;
  const renderCell = createRenderCell(options, () => resolvedColumnPreset);
  const parse = presetParse(options, columnPreset);
  const edit = resolvePresetEdit(options, columnPreset, parse);
  requireParseForEditedFormat(options, edit);

  const format = presetFormat(options, columnPreset);
  resolvedColumnPreset = {
    preset: columnPreset,
    meta: options.meta,
    valueCodec: {
      format,
      parse,
      compare: presetCompare(options, columnPreset, format),
    },
    cellView: {
      renderCell,
    },
    edit,
    activation: options.activation,
    headerBehavior: {
      sortable: options.sortable ?? defaults.sortable,
      renderColumnHeader: options.renderColumnHeader,
      renderColumnHeaderMenu: options.renderColumnHeaderMenu,
    },
  };

  return resolvedColumnPreset;
}

function createRenderCell<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  getOwnResolvedPreset: () => ResolvedColumnPreset<TMeta>,
) {
  const renderDefault = (props: CellRenderProps) => {
    const resolvedColumnPreset =
      resolvedPreset<TMeta>(props.column) ?? getOwnResolvedPreset();
    return renderWithResolvedPreset(resolvedColumnPreset)(props);
  };

  const override = options.renderCell;
  if (!override) return renderDefault;
  return (props: CellRenderProps) =>
    override({ ...props, defaultContent: renderDefault(props) });
}

// A choice column (select, lookup, foreign key) writes a value as its
// choice's label, with the column's own format for a value with no label.
function presetFormat<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  columnPreset: ColumnPreset,
): (value: unknown) => string {
  const format = options.format ?? defaultsFor(columnPreset.kind).format;
  if (isSelectPreset(columnPreset)) {
    return formatSelectChoice(columnPreset, format);
  }
  if (isLookupPreset(columnPreset)) {
    return formatLookupChoice(columnPreset, format);
  }
  return format;
}

// A choice column orders values by the text its cells write (`presetFormat`):
// a choice's label, or a lookup value's label once its entry has loaded and
// the column's own format of the stored value until then.
function presetCompare<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  columnPreset: ColumnPreset,
  format: (value: unknown) => string,
): (a: unknown, b: unknown) => number {
  if (options.compare) return options.compare;
  if (isSelectPreset(columnPreset) || isLookupPreset(columnPreset)) {
    return compareByText(format);
  }
  return defaultsFor(columnPreset.kind).compare;
}

// A choice column parses text by matching a choice's label, then its value;
// text that names no choice is not written.
function presetParse<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  columnPreset: ColumnPreset,
): (value: string, context: CellTextContext) => ParseResult {
  if (options.parse) return options.parse;
  if (isSelectPreset(columnPreset)) return parseSelectChoice(columnPreset);
  if (isLookupPreset(columnPreset)) return parseLookupChoice(columnPreset);
  return defaultsFor(columnPreset.kind).parse;
}

// The timestamp editor opens on the text the cell shows, the column's
// `format`, and commits what the column's `parse` reads from it. The kind's
// parser reads the kind's format; a host `format` without a `parse` that
// reads it would make every edit of the opened text refused, or read on the
// wrong wall clock.
function requireParseForEditedFormat<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  edit: ColumnSchema["edit"],
): void {
  if (edit?.editor !== TimestampEditor) return;
  if (!options.format || options.parse) return;
  throw new Error(
    `Column "${options.id}": a timestamp column with a custom \`format\` ` +
      "needs a `parse` that reads that text, because its editor opens on " +
      'the formatted text. Pass `parse`, or `edit: "none"`.',
  );
}

function resolvePresetEdit<TMeta>(
  options: ColumnPresetOptions<TMeta>,
  columnPreset: ColumnPreset,
  // Pasted text goes through the same parser as text typed into the editor.
  parseText: (value: string, context: CellTextContext) => ParseResult,
): ColumnSchema["edit"] {
  const defaults = defaultsFor(columnPreset.kind);
  const option = options.edit ?? "default";
  if (option === "none") return undefined;
  const defaultEdit = defaults.edit?.(columnPreset);
  if (option === "default") {
    return defaultEdit && { ...defaultEdit, parseText };
  }
  const editor =
    option.editor === undefined || option.editor === "default"
      ? defaultEdit?.editor
      : option.editor;
  if (!editor) return undefined;
  return {
    editor,
    startsOn: option.startsOn ?? defaultEdit?.startsOn ?? [],
    parseText,
  };
}

// A choice column copies the label the cell shows, which its paste parser
// matches first; with headers it gives the stored value beside the label
// (owner question 14f).
function defaultCopyBehavior<TMeta>(
  columnPreset: ColumnPreset,
  resolvedColumnPreset: ResolvedColumnPreset<TMeta>,
): GridColumnCopyBehavior | undefined {
  if (isSelectPreset(columnPreset)) {
    return ({ column }) => choiceCopy(column, resolvedColumnPreset);
  }

  if (isLookupPreset(columnPreset)) {
    return async ({ column, rows }) => {
      const values = rows.map((row) => row.columns[column.id]);
      await columnPreset.lookup.valueLookup
        .loadMissingEntries(values)
        .catch(() => {});
      return choiceCopy(column, resolvedColumnPreset);
    };
  }

  return undefined;
}

function choiceCopy<TMeta>(
  column: ColumnSchema,
  resolvedColumnPreset: ResolvedColumnPreset<TMeta>,
): GridColumnCopy {
  const labelAt = (row: LevelRow) =>
    resolvedColumnPreset.valueCodec.format(row.columns[column.id]);
  return {
    valueAt: labelAt,
    columns: [
      { header: column.id, valueAt: (row) => row.columns[column.id] },
      { header: `${column.id}_label`, valueAt: labelAt },
    ],
  };
}

function numberDisplay<TMeta>(options: NumberColumnOptions<TMeta>) {
  return {
    colorRule: options.colorRule,
    zeroDisplay: options.zeroDisplay,
    strong: options.strong ?? false,
  };
}

export const columnPreset = {
  identifier,
  text,
  number,
  currency,
  percentage,
  date,
  timestamp,
  boolean,
  select,
  lookupValue,
  foreignKey,
  column,
  preset: columnPresetOf,
  meta: columnMeta,
  kind: columnKind,
  width: columnWidth,
  parse: columnParser,
  trackForColumn,
  templateColumns,
};
