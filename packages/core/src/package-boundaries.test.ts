import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Package and module boundaries, checked as text so a new import cannot quietly
// cross them.
//
// - `src/core` is framework-agnostic: it must never import React or `src/react`.
// - Core runtime modules follow the functional-core import matrix:
//   - `shared/` imports nothing outside `shared/`.
//   - The four state modules (`data-sync`, `level-rows`, `levels`, `cursor`)
//     import only `shared/` and never each other.
//   - Every core module is imported only through its single entry file (`index.ts`).
// - `src/react` must never import Node-only modules.
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(packageRoot, "src");
const coreRoot = path.join(srcRoot, "core");

const CORE_MODULE_ALLOWED_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  shared: [],
  "data-sync": ["shared"],
  "level-rows": ["shared"],
  levels: ["shared"],
  cursor: ["shared"],
  movement: ["shared", "data-sync", "level-rows", "levels", "cursor", "transition"],
  effects: ["shared", "data-sync", "level-rows", "levels", "cursor", "transition"],
  requests: [
    "shared",
    "data-sync",
    "level-rows",
    "levels",
    "cursor",
    "movement",
    "effects",
    "transition",
  ],
  projections: ["shared", "data-sync", "level-rows", "levels", "cursor", "transition"],
  notices: ["shared", "data-sync", "level-rows", "levels", "cursor", "transition"],
  transition: [
    "shared",
    "data-sync",
    "level-rows",
    "levels",
    "cursor",
    "requests",
    "movement",
    "effects",
    "projections",
    "notices",
  ],
  shell: ["shared", "transition", "projections", "notices", "effects"],
};

const CORE_MODULES = new Set(Object.keys(CORE_MODULE_ALLOWED_IMPORTS));

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

function importsIn(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specifiers: string[] = [];
  for (const match of text.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function resolvedCoreTarget(fromFile: string, specifier: string): {
  moduleName: string;
  subpath: string;
} | null {
  if (!specifier.startsWith(".")) return null;
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  const rel = path.relative(coreRoot, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  const moduleName = parts[0] ?? "";
  if (!CORE_MODULES.has(moduleName)) return null;
  return {
    moduleName,
    subpath: parts.slice(1).join("/"),
  };
}

describe("package boundaries", () => {
  it("keeps core free of React and the renderer", () => {
    for (const file of filesUnder(coreRoot)) {
      const relative = path.relative(packageRoot, file);
      for (const specifier of importsIn(file)) {
        expect(specifier, `${relative} imports ${specifier}`).not.toMatch(
          /^(react|react-dom)(\/|$)/,
        );
        expect(specifier, `${relative} imports ${specifier}`).not.toMatch(
          /(^|\/)react(\/|$)/,
        );
      }
    }
  });

  it("enforces the core module import matrix", () => {
    for (const [moduleName, allowed] of Object.entries(CORE_MODULE_ALLOWED_IMPORTS)) {
      const moduleDir = path.join(coreRoot, moduleName);
      if (!existsSync(moduleDir)) continue;
      const allowedSet = new Set(allowed);

      for (const file of filesUnder(moduleDir)) {
        const relative = path.relative(packageRoot, file);
        for (const specifier of importsIn(file)) {
          if (!specifier.startsWith(".")) continue;
          const resolved = path.resolve(path.dirname(file), specifier);
          const relToModule = path.relative(moduleDir, resolved);
          // Intra-module imports are always allowed.
          if (!relToModule.startsWith("..") && !path.isAbsolute(relToModule)) continue;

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

  it("imports every core module only through its single entry file", () => {
    for (const file of filesUnder(srcRoot)) {
      const relative = path.relative(packageRoot, file);
      for (const specifier of importsIn(file)) {
        const target = resolvedCoreTarget(file, specifier);
        if (!target) continue;

        const targetDir = path.join(coreRoot, target.moduleName);
        const relFromTargetDir = path.relative(targetDir, file);
        // Files inside the module itself may import internal siblings.
        if (!relFromTargetDir.startsWith("..") && !path.isAbsolute(relFromTargetDir)) {
          continue;
        }

        const isEntry =
          target.subpath === "" ||
          target.subpath === "index" ||
          target.subpath === "index.ts";
        expect(
          isEntry,
          `${relative} imports internal file "${specifier}" of core/${target.moduleName}; import through its entry file instead`,
        ).toBe(true);
      }
    }
  });

  it("keeps the renderer out of Node-only modules", () => {
    for (const file of filesUnder(path.join(srcRoot, "react"))) {
      const relative = path.relative(packageRoot, file);
      for (const specifier of importsIn(file)) {
        expect(specifier, `${relative} imports ${specifier}`).not.toMatch(/^node:/);
      }
    }
  });

  it("lists every TypeScript entry in package.json exports", () => {
    const manifest = JSON.parse(
      readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ) as { exports: Record<string, { "strata:source"?: string }> };
    const sources = Object.values(manifest.exports)
      .map((entry) => entry["strata:source"])
      .filter((source): source is string => typeof source === "string" && /\.tsx?$/.test(source));
    expect(sources.sort()).toEqual(["./src/index.ts", "./src/react/index.ts"]);
  });
});
