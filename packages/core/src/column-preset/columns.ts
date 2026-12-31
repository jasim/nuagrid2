import type { LevelRow } from "../core/shared";
import type {
  CellRenderProps,
  CellTextContext,
  ColumnSchema,
  ParseResult,
  ColumnCopy,
  ColumnCopyBehavior,
} from "../react/schema";
import { createTextComparator, defaultsFor } from "./defaults";
import {
  createLookupChoiceFormatter,
  createLookupChoiceParser,
  createSelectChoiceFormatter,
  createSelectChoiceParser,
} from "./choice";
import { percentText } from "./format";
import { normalizeSelectOptions } from "./select-options";
import {
  GRID_RESOLVED_COLUMN_PRESET,
  isLookupPreset,
  isSelectPreset,
  columnKindOf,
  columnMetaOf,
  columnParserOf,
  columnPresetOf,
  resolvedPresetOf,
  columnWidthOf,
  type ColumnPreset,
  type ColumnWithResolvedPreset,
} from "./preset";
import type { ColumnPresetValueCodec, ResolvedColumnPreset } from "./resolved-preset";
import { createPresetCellRenderer } from "./render";
import { TimestampEditor } from "./editors/TimestampEditor";
import { templateColumns, trackForColumn } from "./width";
import type {
  ColumnPresetKind,
  ColumnPresetOptions,
  TemporalColumnOptions,
  LookupColumnOptions,
  NumberColumnOptions,
  SelectColumnOptions,
  TextColumnOptions,
} from "./types";
import type { ColumnGroupBehavior } from "../react/schema";
import { temporalGroupKey } from "./temporal";
import { displayTimeZone } from "./display-zone";
import { finiteNumericValue } from "../core/values";
import { createColumnFilter, type ColumnFilter, type FilterValue } from "../core/filter";

export function identifier<Meta = unknown>(options: ColumnPresetOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "identifier" });
}

export function text<Meta = unknown>(options: TextColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "text" });
}

export function number<Meta = unknown>(options: NumberColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "number" });
}

export function currency<Meta = unknown>(options: NumberColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "currency" });
}

export function percentage<Meta = unknown>(options: NumberColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "percentage" });
}

/**
 * A date or timestamp column, written on the wall clock the page publishes
 * with `setDisplayTimeZone` — see `display-zone.ts` for why the column does
 * not carry a zone of its own.
 */
export function date<Meta = unknown>(options: TemporalColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "date" });
}

export function timestamp<Meta = unknown>(options: TemporalColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "timestamp" });
}

export function boolean<Meta = unknown>(options: ColumnPresetOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "boolean" });
}

export function select<Meta = unknown>(options: SelectColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "select" });
}

export function lookupValue<Meta = unknown>(options: LookupColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "lookupValue" });
}

export function foreignKey<Meta = unknown>(options: LookupColumnOptions<Meta>): ColumnSchema {
  return column<Meta>({ ...options, kind: "foreignKey" });
}

export function column<Meta = unknown>(options: ColumnPresetOptions<Meta>): ColumnSchema {
  return createColumn(options);
}

function createColumn<Meta>(options: ColumnPresetOptions<Meta>): ColumnSchema {
  const preset = normalizePreset(options);
  const resolvedPreset = resolveColumnPreset(options, preset);
  const copy = options.copy ?? defaultCopyBehavior(preset, resolvedPreset);
  const defaults = defaultsFor(preset.kind);
  const out: ColumnWithResolvedPreset<Meta> = {
    id: options.id,
    name: options.name,
    isSortable: options.isSortable,
    compare: resolvedPreset.valueCodec.compare,
    renderCell: resolvedPreset.cellRenderer.renderCell,
    align: preset.layout.align,
    ...(options.verticalAlign ? { verticalAlign: options.verticalAlign } : {}),
    edit: resolvedPreset.edit,
    ...(options.isBackspaceCellClearDisabled ? { isBackspaceCellClearDisabled: true as const } : {}),
    activation: resolvedPreset.activation,
    meta: options.meta,
    ...(copy ? { copy } : {}),
    isGroupable: options.isGroupable ?? defaults.isGroupable,
    group: presetGroup(options, preset, resolvedPreset),
    ...(options.aggregate ? { aggregate: options.aggregate } : {}),
    ...presetFilter(options, preset, resolvedPreset),
    [GRID_RESOLVED_COLUMN_PRESET]: resolvedPreset,
  };
  return out;
}

// The column's filter: the type its kind gives, or the option's `type`, with
// the option's operators. A select column filters by its options (a lookup
// column's values come from its lookup); cells read as the column writes them.
function presetFilter<Meta>(
  options: ColumnPresetOptions<Meta>,
  preset: ColumnPreset,
  resolvedPreset: ResolvedColumnPreset<Meta>,
): { filter?: ColumnFilter } {
  if (options.filter === false) return {};
  const option = options.filter ?? {};
  const type = option.type ?? defaultsFor(preset.kind).filterType;
  if (type === undefined) return {};
  const selectOptions = isSelectPreset(preset)
    ? preset.select.options.map(({ value, label }) => ({
        value: value as FilterValue,
        label,
      }))
    : undefined;
  return {
    filter: createColumnFilter({
      type,
      operators: option.operators,
      format: resolvedPreset.valueCodec.format,
      selectOptions,
      lookupKeyType: option.lookupKeyType,
      label: `Column "${options.id}"`,
    }),
  };
}

// A heading labels its key as the column's cells write a value: a choice's
// label, a lookup's display text, a formatted number or date. A date or
// timestamp column groups by a calendar unit, the day unless `groupUnit` says
// otherwise; its keys (`2024-03`, `2024-Q1`) order as text, which is the
// column's own compare. A host's own `group.getKey` makes keys the preset knows
// nothing about, so the preset then adds neither a label nor an order.
function presetGroup<Meta>(
  options: ColumnPresetOptions<Meta>,
  preset: ColumnPreset,
  resolvedPreset: ResolvedColumnPreset<Meta>,
): ColumnGroupBehavior {
  if (options.group?.getKey) return options.group;
  const format = (groupKey: unknown) => resolvedPreset.valueCodec.format(groupKey);
  if (preset.kind !== "date" && preset.kind !== "timestamp") {
    return { ...options.group, formatLabel: options.group?.formatLabel ?? format };
  }
  const groupUnit = (options as TemporalColumnOptions<Meta>).groupUnit ?? "day";
  return {
    getKey: (value: unknown) => temporalGroupKey(value, groupUnit, displayTimeZone()),
    formatLabel: options.group?.formatLabel ?? format,
    compare: options.group?.compare ?? resolvedPreset.valueCodec.compare,
  };
}

function normalizePreset<Meta>(options: ColumnPresetOptions<Meta>): ColumnPreset {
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
        number: numberDisplay(options as NumberColumnOptions<Meta>),
      };
    case "currency":
      return {
        ...base,
        kind: "currency",
        currency: numberDisplay(options as NumberColumnOptions<Meta>),
      };
    case "percentage":
      return {
        ...base,
        kind: "percentage",
        percentage: numberDisplay(options as NumberColumnOptions<Meta>),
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
          options: normalizeSelectOptions((options as SelectColumnOptions<Meta>).options ?? []),
        },
      };
    case "lookupValue":
      return {
        ...base,
        kind: "lookupValue",
        lookup: {
          valueLookup: (options as LookupColumnOptions<Meta>).valueLookup,
          searchLookup: (options as LookupColumnOptions<Meta>).searchLookup,
        },
        renderEntry: (options as LookupColumnOptions<Meta>).renderEntry,
        getLookupForRow: (options as LookupColumnOptions<Meta>).getLookupForRow,
      };
    case "foreignKey":
      return {
        ...base,
        kind: "foreignKey",
        lookup: {
          valueLookup: (options as LookupColumnOptions<Meta>).valueLookup,
          searchLookup: (options as LookupColumnOptions<Meta>).searchLookup,
        },
        renderEntry: (options as LookupColumnOptions<Meta>).renderEntry,
        getLookupForRow: (options as LookupColumnOptions<Meta>).getLookupForRow,
      };
    case "text":
      return {
        ...base,
        kind: "text",
        text: {
          display: (options as TextColumnOptions<Meta>).display,
        },
      };
    default:
      return {
        ...base,
        kind: columnKind,
      } as ColumnPreset;
  }
}

function resolveColumnPreset<Meta>(
  options: ColumnPresetOptions<Meta>,
  preset: ColumnPreset,
): ResolvedColumnPreset<Meta> {
  let resolvedPreset: ResolvedColumnPreset<Meta>;
  const renderCell = createRenderCell(options, () => resolvedPreset);
  const parse = resolvePresetParser(options, preset);
  const edit = resolvePresetEdit(options, preset, parse);
  requireParseForEditedFormat(options, edit);

  const format = resolvePresetFormatter(options, preset);
  resolvedPreset = {
    preset,
    meta: options.meta,
    valueCodec: {
      format,
      parse,
      compare: resolvePresetComparator(options, preset, format),
    },
    cellRenderer: {
      renderCell,
    },
    edit,
    activation: options.activation,
  };

  return resolvedPreset;
}

function createRenderCell<Meta>(
  options: ColumnPresetOptions<Meta>,
  getOwnResolvedPreset: () => ResolvedColumnPreset<Meta>,
) {
  const renderDefault = (props: CellRenderProps) => {
    const resolvedPreset = resolvedPresetOf<Meta>(props.column) ?? getOwnResolvedPreset();
    return createPresetCellRenderer(resolvedPreset)(props);
  };

  const override = options.renderCell;
  if (!override) return renderDefault;
  return (props: CellRenderProps) => override({ ...props, defaultContent: renderDefault(props) });
}

// A choice column (select, lookup, foreign key) writes a value as its
// choice's label, with the column's own format for a value with no label.
function resolvePresetFormatter<Meta>(
  options: ColumnPresetOptions<Meta>,
  preset: ColumnPreset,
): (value: unknown) => string {
  const format = options.format ?? defaultsFor(preset.kind).format;
  if (isSelectPreset(preset)) {
    return createSelectChoiceFormatter(preset, format);
  }
  if (isLookupPreset(preset)) {
    return createLookupChoiceFormatter(preset, format);
  }
  return format;
}

// A choice column orders values by the text its cells write (`resolvePresetFormatter`):
// a choice's label, or a lookup value's label once its entry has loaded and
// the column's own format of the stored value until then.
function resolvePresetComparator<Meta>(
  options: ColumnPresetOptions<Meta>,
  preset: ColumnPreset,
  format: (value: unknown) => string,
): (a: unknown, b: unknown) => number {
  if (options.compare) return options.compare;
  if (isSelectPreset(preset) || isLookupPreset(preset)) {
    return createTextComparator(format);
  }
  return defaultsFor(preset.kind).compare;
}

// A choice column parses text by matching a choice's label, then its value;
// text that names no choice is not written. A lookup has no parser that answers
// at once: see `createLookupChoiceParser`.
function resolvePresetParser<Meta>(
  options: ColumnPresetOptions<Meta>,
  preset: ColumnPreset,
): ColumnPresetValueCodec["parse"] {
  if (options.parse) return options.parse;
  if (isSelectPreset(preset)) return createSelectChoiceParser(preset);
  if (isLookupPreset(preset)) return undefined;
  return defaultsFor(preset.kind).parse;
}

// The timestamp editor opens on the text the cell shows, the column's
// `format`, and commits what the column's `parse` reads from it. The kind's
// parser reads the kind's format; a host `format` without a `parse` that
// reads it would make every edit of the opened text refused, or read on the
// wrong wall clock.
function requireParseForEditedFormat<Meta>(options: ColumnPresetOptions<Meta>, edit: ColumnSchema["edit"]): void {
  if (edit?.editor !== TimestampEditor) return;
  if (!options.format || options.parse) return;
  throw new Error(
    `Column "${options.id}": a timestamp column with a custom \`format\` ` +
      "needs a `parse` that reads that text, because its editor opens on " +
      'the formatted text. Pass `parse`, or `edit: "none"`.',
  );
}

function resolvePresetEdit<Meta>(
  options: ColumnPresetOptions<Meta>,
  preset: ColumnPreset,
  parse: ColumnPresetValueCodec["parse"],
): ColumnSchema["edit"] {
  const defaults = defaultsFor(preset.kind);
  const option = options.edit ?? "default";
  if (option === "none") return undefined;
  // Pasted text goes through the same parser as text typed into the editor. A
  // lookup's editor searches for the text, and so does its paste.
  const parseText = parse ?? (isLookupPreset(preset) ? createLookupChoiceParser(preset) : undefined);
  const defaultEdit = defaults.createEditBehavior?.(preset);
  if (option === "default") {
    return defaultEdit && { ...defaultEdit, parseText };
  }
  const editor = option.editor === undefined || option.editor === "default" ? defaultEdit?.editor : option.editor;
  if (!editor) return undefined;
  return {
    editor,
    startsOn: option.startsOn ?? defaultEdit?.startsOn ?? [],
    canEdit: option.canEdit,
    parseText,
  };
}

// A choice column copies the label the cell shows, which its paste parser
// matches first; with headers it gives the stored value beside the label
// (owner question 14f).
function defaultCopyBehavior<Meta>(
  preset: ColumnPreset,
  resolvedPreset: ResolvedColumnPreset<Meta>,
): ColumnCopyBehavior | undefined {
  if (isSelectPreset(preset)) {
    return ({ column }) => choiceCopy(column, resolvedPreset);
  }

  if (isLookupPreset(preset)) {
    return async ({ column, rows }) => {
      const values = rows.map((row) => row.values[column.id]);
      await preset.lookup.valueLookup.loadMissingEntries(values).catch(() => {});
      return choiceCopy(column, resolvedPreset);
    };
  }

  // Paste reads a number as percent, so the stored 0.4 would come back as 0.004.
  if (preset.kind === "percentage") {
    return ({ column }) => ({
      getValue: (row) => {
        const value = row.values[column.id];
        return finiteNumericValue(value) === null ? value : `${percentText(value)}%`;
      },
    });
  }

  return undefined;
}

function choiceCopy<Meta>(column: ColumnSchema, resolvedPreset: ResolvedColumnPreset<Meta>): ColumnCopy {
  const labelAt = (row: LevelRow) => resolvedPreset.valueCodec.format(row.values[column.id]);
  return {
    getValue: labelAt,
    columns: [
      { header: column.id, getValue: (row) => row.values[column.id] },
      { header: `${column.id}_label`, getValue: labelAt },
    ],
  };
}

function numberDisplay<Meta>(options: NumberColumnOptions<Meta>) {
  return {
    colorRule: options.colorRule,
    zeroDisplay: options.zeroDisplay,
    isStrong: options.isStrong ?? false,
  };
}
