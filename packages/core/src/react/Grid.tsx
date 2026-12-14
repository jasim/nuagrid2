import { Fragment, useCallback, useMemo, useState, type CSSProperties } from "react";
import {
  capabilitiesFor,
  childPath,
  makeRowId,
  namespaceFor,
  pathKey,
  pathLevelName,
  rootPath,
  rowIdKey,
  type GridPath,
  type LevelRow,
  type RowId,
  type RowKey,
  type TreeNode,
} from "../core/shared";
import { templateColumns } from "../column-preset/width";
import presetStyles from "../column-preset/column-preset.module.css";
import type { GridSchema, LevelSchema } from "./schema";
import gridStyles from "./grid.module.css";
import { cn } from "./internal/class-names";
import {
  RowExpansionContext,
  type RowExpansionController,
} from "./cells/ExpandableCellFrame";

export interface GridProps {
  readonly schema: GridSchema;
  readonly data: readonly TreeNode[];
  readonly defaultExpanded?: "all" | "none" | readonly RowKey[];
  readonly className?: string;
  readonly style?: CSSProperties;
}

function childNodesOf(
  node: TreeNode,
  childLevelName: string,
): readonly TreeNode[] {
  const entry = node.children?.[childLevelName];
  if (!entry) return [];
  return Array.isArray(entry) ? entry : [entry as TreeNode];
}

function formatLevelLabel(levelName: string): string {
  return levelName.length === 0
    ? ""
    : levelName[0].toUpperCase() + levelName.slice(1);
}

function collectInitialExpanded(
  schema: GridSchema,
  nodes: readonly TreeNode[],
  defaultExpanded: "all" | "none" | readonly RowKey[],
): Set<string> {
  const expanded = new Set<string>();
  if (defaultExpanded === "none") return expanded;
  const allowSet =
    defaultExpanded === "all" ? null : new Set<RowKey>(defaultExpanded);

  const visit = (levelName: string, path: GridPath, rows: readonly TreeNode[]) => {
    const level = schema.levels[levelName];
    if (!level || level.childLevels.length === 0) return;
    for (const node of rows) {
      const kind = node.kind ?? "record";
      const caps = capabilitiesFor(kind);
      if (caps.expandable !== "toggle") continue;
      const rowId = makeRowId(path, namespaceFor(kind), node.rowKey);
      if (allowSet === null || allowSet.has(node.rowKey)) {
        expanded.add(rowIdKey(rowId));
      }
      for (const childLevelName of level.childLevels) {
        const children = childNodesOf(node, childLevelName);
        if (children.length > 0) {
          visit(
            childLevelName,
            childPath(path, node.rowKey, childLevelName),
            children,
          );
        }
      }
    }
  };

  visit(schema.rootLevel, rootPath(schema.rootLevel), nodes);
  return expanded;
}

/**
 * Plain React renderer for hierarchical grid data using divs and CSS Grid.
 * Uses Nuagrid's schema, column presets, styles, and core identities without
 * the runtime, ready to be replaced piece-by-piece as Nuagrid2 is built.
 */
export function Grid({
  schema,
  data,
  defaultExpanded = "all",
  className,
  style,
}: GridProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() =>
    collectInitialExpanded(schema, data, defaultExpanded),
  );

  const toggle = useCallback((rowId: RowId) => {
    const key = rowIdKey(rowId);
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const isExpanded = useCallback(
    (rowId: RowId) => expandedKeys.has(rowIdKey(rowId)),
    [expandedKeys],
  );

  const expansion = useMemo<RowExpansionController>(
    () => ({
      canExpand: (path) => {
        const levelName = pathLevelName(path);
        return (schema.levels[levelName]?.childLevels.length ?? 0) > 0;
      },
      isExpanded,
      toggle,
    }),
    [schema, isExpanded, toggle],
  );

  const rootLevel = schema.levels[schema.rootLevel];
  if (!rootLevel) return null;

  return (
    <RowExpansionContext.Provider value={expansion}>
      <GridLevel
        schema={schema}
        level={rootLevel}
        path={rootPath(schema.rootLevel)}
        depth={0}
        nodes={data}
        isExpanded={isExpanded}
        className={className}
        style={style}
      />
    </RowExpansionContext.Provider>
  );
}

function GridLevel({
  schema,
  level,
  path,
  depth,
  nodes,
  isExpanded,
  className,
  style,
}: {
  schema: GridSchema;
  level: LevelSchema;
  path: GridPath;
  depth: number;
  nodes: readonly TreeNode[];
  isExpanded: (rowId: RowId) => boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const cols = templateColumns(level.columns);
  const gridStyle = {
    "--nua-grid-template-columns": cols,
    ...style,
  } as CSSProperties;

  return (
    <div
      role="grid"
      className={cn(gridStyles.root, presetStyles.presetGrid, className)}
      style={gridStyle}
      data-testid={depth === 0 ? "grid" : undefined}
      data-grid-path={pathKey(path)}
      data-grid-level={level.name}
      data-grid-depth={String(depth)}
      data-row-header-kind={level.rowHeaderColumn ?? "none"}
    >
      <div role="rowgroup" data-grid-part="header">
        {depth > 0 ? (
          <div data-grid-part="level-label-row">
            <div data-grid-part="level-label-cell">
              {formatLevelLabel(level.name)}
            </div>
          </div>
        ) : null}
        <div role="row" data-grid-part="header-row">
          {level.columns.map((column) => (
            <div
              key={column.id}
              role="columnheader"
              data-grid-part="header-cell"
              data-col-id={column.id}
              data-align={column.align ?? "left"}
              data-sortable="false"
            >
              <span data-grid-part="cell-content">{column.name}</span>
            </div>
          ))}
        </div>
      </div>

      <div role="rowgroup" data-grid-part="body">
        {nodes.map((node) => {
          const kind = node.kind ?? "record";
          const caps = capabilitiesFor(kind);
          const rowId = makeRowId(path, namespaceFor(kind), node.rowKey);
          const row: LevelRow = {
            kind,
            id: rowId,
            selectable: caps.selectable,
            columns: node.columns,
            source: node,
            ...(node.variant !== undefined ? { variant: node.variant } : {}),
          };
          const expanded =
            caps.expandable === "toggle" &&
            level.childLevels.length > 0 &&
            isExpanded(rowId);

          return (
            <Fragment key={rowIdKey(rowId)}>
              <div
                role="row"
                data-grid-part="row"
                data-row-id={rowIdKey(rowId)}
                data-row-key={node.rowKey}
                data-row-kind={row.kind}
                data-row-variant={row.variant}
                data-expanded={expanded ? "true" : undefined}
              >
                {level.columns.map((column) => (
                  <div
                    key={column.id}
                    role="gridcell"
                    data-grid-part="cell"
                    data-col-id={column.id}
                    data-align={column.align ?? "left"}
                    data-cell-status="none"
                  >
                    <div data-grid-part="cell-content">
                      {column.renderCell({
                        value: node.columns[column.id],
                        row,
                        column,
                        path,
                        activation: null,
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {expanded
                ? level.childLevels.map((childLevelName) => {
                    const childLevel = schema.levels[childLevelName];
                    const childNodes = childNodesOf(node, childLevelName);
                    if (!childLevel || childNodes.length === 0) return null;
                    const nextPath = childPath(
                      path,
                      node.rowKey,
                      childLevelName,
                    );
                    return (
                      <div
                        key={pathKey(nextPath)}
                        data-grid-part="child-level"
                      >
                        <GridLevel
                          schema={schema}
                          level={childLevel}
                          path={nextPath}
                          depth={depth + 1}
                          nodes={childNodes}
                          isExpanded={isExpanded}
                        />
                      </div>
                    );
                  })
                : null}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
