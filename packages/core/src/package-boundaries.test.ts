import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Package and module boundaries, checked as text so a new import cannot quietly
// cross them.
//
// - `src/core` is framework-agnostic: it must never import React or `src/react`.
// - Core runtime modules follow the functional-core import matrix:
//   - `filter/` imports only `core/values.ts`, so a server can use it without the grid.
//   - `shared/` imports only `filter/`, whose `LevelFilter` a `Query` holds.
//   - `node-table/` keeps rows in memory, and only those that make or show them read it: `data-source/` and `listed-rows/`.
//   - `data-source/`, which hosts call, imports only `shared/`, `filter/` and `node-table/`; the shell alone calls a data source.
//   - The four state modules (`data-sync`, `listed-rows`, `open-levels`, `cursor`)
//     import only `shared/` (`listed-rows` the node table too) and never each other.
//   - `cell-range` reads the state, and `requests`, `selectors` and `transition` read it.
//   - `copy/` turns cells into text and back, for `src/react`; no other core module reads it.
//   - `effects`, `selectors` and `notices` read the state and the list of changes `transition` made.
//   - Every core module is imported only through its single entry file (`index.ts`).
//   - A module exported under a name (`OpenLevels`, `ListedRows`) gives its functions that way, and its types by
//     their own names: `LevelsChange`, never `OpenLevels.LevelsChange`.
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(packageRoot, "src");
const coreRoot = path.join(srcRoot, "core");

const CORE_MODULE_ALLOWED_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  // `core/values.ts` is one file and not a directory. It stands here so that a module may be allowed to import it.
  values: [],
  filter: ["values"],
  shared: ["filter"],
  "node-table": ["shared"],
  "data-source": ["shared", "filter", "node-table"],
  "data-sync": ["shared"],
  "listed-rows": ["shared", "node-table"],
  "open-levels": ["shared"],
  cursor: ["shared"],
  copy: ["shared", "values"],
  "cell-range": ["shared", "listed-rows", "open-levels", "cursor", "transition"],
  movement: ["shared", "data-sync", "listed-rows", "open-levels", "cursor", "transition"],
  effects: ["shared", "data-sync", "listed-rows", "open-levels", "cursor", "transition"],
  requests: [
    "shared",
    "data-sync",
    "listed-rows",
    "open-levels",
    "cursor",
    "cell-range",
    "movement",
    "effects",
    "transition",
  ],
  selectors: ["shared", "data-sync", "listed-rows", "open-levels", "cursor", "cell-range", "transition"],
  notices: ["shared", "data-sync", "listed-rows", "open-levels", "cursor", "transition"],
  transition: [
    "shared",
    "data-sync",
    "listed-rows",
    "open-levels",
    "cursor",
    "cell-range",
    "requests",
    "movement",
    "effects",
    "selectors",
    "notices",
  ],
  shell: ["shared", "data-source", "transition", "selectors", "notices", "effects"],
};

const CORE_MODULES = Object.keys(CORE_MODULE_ALLOWED_IMPORTS);

// These sit beside `src/core` rather than in it, under the same import rules.
const MODULES_BESIDE_CORE = new Set(["selectors", "shell"]);

function moduleDirectoryOf(moduleName: string): string {
  return path.join(MODULES_BESIDE_CORE.has(moduleName) ? srcRoot : coreRoot, moduleName);
}

function filesUnder(directory: string, { areTestsIncluded = false } = {}): string[] {
  if (!existsSync(directory)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full, { areTestsIncluded }));
    else if (/\.tsx?$/.test(entry) && (areTestsIncluded || !/\.test\.tsx?$/.test(entry))) out.push(full);
  }
  return out;
}

function removeComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
}

function importsIn(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specifiers: string[] = [];
  for (const match of text.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function resolvedCoreTarget(
  fromFile: string,
  specifier: string,
): {
  moduleName: string;
  subpath: string;
} | null {
  if (!specifier.startsWith(".")) return null;
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  for (const moduleName of CORE_MODULES) {
    const subpath = path.relative(moduleDirectoryOf(moduleName), resolved);
    if (!subpath.startsWith("..") && !path.isAbsolute(subpath)) {
      return { moduleName, subpath };
    }
  }
  return null;
}

describe("package boundaries", () => {
  it("keeps core free of React and the renderer", () => {
    for (const file of filesUnder(coreRoot)) {
      const relative = path.relative(packageRoot, file);
      for (const specifier of importsIn(file)) {
        expect(specifier, `${relative} imports ${specifier}`).not.toMatch(/^(react|react-dom)(\/|$)/);
        expect(specifier, `${relative} imports ${specifier}`).not.toMatch(/(^|\/)react(\/|$)/);
      }
    }
  });

  it("enforces the core module import matrix", () => {
    for (const [moduleName, allowed] of Object.entries(CORE_MODULE_ALLOWED_IMPORTS)) {
      const moduleDirectory = moduleDirectoryOf(moduleName);
      if (!existsSync(moduleDirectory)) continue;
      const allowedSet = new Set(allowed);

      for (const file of filesUnder(moduleDirectory)) {
        const relative = path.relative(packageRoot, file);
        for (const specifier of importsIn(file)) {
          if (!specifier.startsWith(".")) continue;
          const resolved = path.resolve(path.dirname(file), specifier);
          const relativeToModule = path.relative(moduleDirectory, resolved);
          // Intra-module imports are always allowed.
          if (!relativeToModule.startsWith("..") && !path.isAbsolute(relativeToModule)) continue;

          const target = resolvedCoreTarget(file, specifier);
          expect(
            target !== null && allowedSet.has(target.moduleName),
            `${relative} may not import ${specifier} (allowed modules: ${
              allowed.length > 0 ? allowed.join(", ") : "none"
            })`,
          ).toBe(true);
        }
      }
    }
  });

  it("names a module's types on their own, not through the module", () => {
    const namespaces = filesUnder(srcRoot)
      .filter((file) => path.basename(file) === "index.ts")
      .flatMap((file) =>
        [...readFileSync(file, "utf8").matchAll(/^export (?:\* as ([A-Z]\w*) from|const ([A-Z]\w*)\s*=)/gm)].map(
          (match) => match[1] ?? match[2],
        ),
      );
    if (namespaces.length === 0) return;
    // A type starts with a capital and goes on in lower case; a function does not, and a constant is all capitals.
    const typeThroughNamespace = new RegExp(`\\b(?:${namespaces.join("|")})\\.[A-Z][a-z]\\w*`, "g");

    for (const file of filesUnder(srcRoot, { areTestsIncluded: true })) {
      const found = removeComments(readFileSync(file, "utf8")).match(typeThroughNamespace) ?? [];
      expect(
        found,
        `${path.relative(packageRoot, file)} reaches a type through its module; import the type by name`,
      ).toEqual([]);
    }
  });

  it("imports every core module only through its single entry file", () => {
    for (const file of filesUnder(srcRoot)) {
      const relative = path.relative(packageRoot, file);
      for (const specifier of importsIn(file)) {
        const target = resolvedCoreTarget(file, specifier);
        if (!target) continue;

        const targetDirectory = moduleDirectoryOf(target.moduleName);
        const relativeFromTargetDirectory = path.relative(targetDirectory, file);
        // Files inside the module itself may import internal siblings.
        if (!relativeFromTargetDirectory.startsWith("..") && !path.isAbsolute(relativeFromTargetDirectory)) {
          continue;
        }

        const isEntry = target.subpath === "" || target.subpath === "index" || target.subpath === "index.ts";
        expect(
          isEntry,
          `${relative} imports internal file "${specifier}" of core/${target.moduleName}; import through its entry file instead`,
        ).toBe(true);
      }
    }
  });
});
