import type { LevelRowKind } from "./level-row-kind";

declare const gridPathBrand: unique symbol;
declare const rowIdBrand: unique symbol;

export type GridPath = { readonly [gridPathBrand]: true };
export type RowId = { readonly [rowIdBrand]: true };
export type ColId = string;
export type RowKey = string;
export type Coord = { readonly rowId: RowId; readonly colId: ColId };
export type CellCursor = {
  readonly path: GridPath;
  readonly rowId: RowId;
  readonly colId: ColId;
};
export type PathEdge = { readonly rowKey: RowKey; readonly levelName: string };

// Internal wire shapes (private — never exported)
type RawPath = [rootLevelName: string, ...edges: [RowKey, string][]];
type RawRowId = [path: GridPath, kind: LevelRowKind, rowKey: RowKey];

const encodePath = (raw: RawPath): GridPath =>
    JSON.stringify(raw) as unknown as GridPath;

const decodePath = (path: GridPath): RawPath =>
    JSON.parse(path as unknown as string) as RawPath;

const decodeRowId = (id: RowId): RawRowId =>
    JSON.parse(id as unknown as string) as RawRowId;

// --- GridPath ---

export function rootPath(rootLevelName: string): GridPath {
    return encodePath([rootLevelName]);
}

export function childPath(
    parent: GridPath,
    parentRowKey: RowKey,
    childLevelName: string,
): GridPath {
    if (parentRowKey === "") throw new Error("childPath: empty rowKey");
    return encodePath([...decodePath(parent), [parentRowKey, childLevelName]]);
}

export function pathLevelName(path: GridPath): string {
    const [root, ...edges] = decodePath(path);
    return edges.length === 0 ? root : edges[edges.length - 1][1];
}

export function pathDepth(path: GridPath): number {
    return decodePath(path).length - 1;
}

export function pathParent(path: GridPath): {
    readonly parent: GridPath;
    readonly parentRowKey: RowKey;
    readonly childLevelName: string;
} | null {
    const raw = decodePath(path);
    if (raw.length === 1) return null;
    const [parentRowKey, childLevelName] = raw[raw.length - 1] as [RowKey, string];
    return {
        parent: encodePath(raw.slice(0, -1) as RawPath),
        parentRowKey,
        childLevelName,
    };
}

export function pathEdges(path: GridPath): readonly PathEdge[] {
    const [, ...edges] = decodePath(path);
    return edges.map(([rowKey, levelName]) => ({ rowKey, levelName }));
}

/** Opaque string for React `key` and DOM `data-*` attributes only. */
export function pathKey(path: GridPath): string {
    return path as unknown as string;
}

// --- RowId ---

export function makeRowId(
    path: GridPath,
    kind: LevelRowKind,
    rowKey: RowKey,
): RowId {
    if (rowKey === "") throw new Error("makeRowId: empty rowKey");
    return JSON.stringify([path, kind, rowKey]) as unknown as RowId;
}

export function makeDataRowId(path: GridPath, rowKey: RowKey): RowId {
    return makeRowId(path, "data", rowKey);
}

export function rowPath(id: RowId): GridPath {
    return decodeRowId(id)[0];
}

export function rowKind(id: RowId): LevelRowKind {
    return decodeRowId(id)[1];
}

export function rowKey(id: RowId): RowKey {
    return decodeRowId(id)[2];
}

/** Opaque string for React `key` and DOM `data-*` attributes only. */
export function rowIdKey(id: RowId): string {
    return id as unknown as string;
}