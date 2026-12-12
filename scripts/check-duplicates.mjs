#!/usr/bin/env node

// Checks that an app and the @strata/core it depends on load the same copy of
// React and React DOM.
//
//   node scripts/check-duplicates.mjs <app-dir>
//   pnpm check:duplicates <app-dir>
//
// When an app links a Strata checkout ("@strata/core": "link:..."), the
// package's files live in the checkout, and a bare `import "react"` in them
// resolves from the checkout's own node_modules. The app then holds two copies
// of React: hooks throw "Invalid hook call".
//
// The script resolves each shared package twice, as Node resolves it: from the
// app's root and from the real (symlink-resolved) directory of the app's
// @strata/core. Two different files fail unless the app's Vite config lists the
// package in `resolve.dedupe`, which makes Vite load the app's copy.
//
// Exit codes: 0 shared or deduplicated, 1 two copies, 2 usage/resolution error.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const SHARED_PACKAGES = ["react", "react-dom"];
const PACKAGE_NAME = "@strata/core";

function usage(message) {
  if (message) console.error(message);
  console.error("Usage: node scripts/check-duplicates.mjs <app-dir>");
  process.exit(2);
}

const appArg = process.argv[2];
if (!appArg || appArg === "-h" || appArg === "--help") usage();
const appDir = resolve(appArg);
const appManifest = join(appDir, "package.json");
if (!existsSync(appManifest)) usage(`No package.json in ${appDir}`);

function locate(fromDir, name) {
  const require = createRequire(join(fromDir, "noop.js"));
  let manifest;
  try {
    manifest = require.resolve(`${name}/package.json`);
  } catch {
    return null;
  }
  const real = realpathSync(manifest);
  const { version } = JSON.parse(readFileSync(real, "utf8"));
  return { dir: dirname(real), version };
}

function viteDedupe(dir) {
  const configs = readdirSync(dir).filter((file) =>
    /^vite\.config\.(?:[cm]?[jt]s)$/.test(file),
  );
  const names = new Set();
  for (const file of configs) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const match of text.matchAll(/dedupe\s*:\s*\[([^\]]*)\]/g)) {
      for (const name of match[1].matchAll(/["']([^"']+)["']/g)) names.add(name[1]);
    }
  }
  return names;
}

const pkg = locate(appDir, PACKAGE_NAME);
if (!pkg) {
  console.error(`${PACKAGE_NAME} is not resolvable from ${appDir}. Run the app's install first.`);
  process.exit(2);
}

const linked = !pkg.dir.includes("/node_modules/");
console.log(`App:     ${appDir}`);
console.log(`Package: ${pkg.dir} (${pkg.version}${linked ? ", linked checkout" : ""})`);
console.log();

const dedupe = viteDedupe(appDir);
let failures = 0;
for (const name of SHARED_PACKAGES) {
  const fromApp = locate(appDir, name);
  const fromPackage = locate(pkg.dir, name);
  if (!fromApp || !fromPackage) {
    const where = !fromApp ? "the app" : "the package";
    console.log(`?  ${name}: not resolvable from ${where}`);
    if (!fromApp) failures++;
    continue;
  }
  if (fromApp.dir === fromPackage.dir) {
    console.log(`ok ${name} ${fromApp.version}: one copy`);
    continue;
  }
  const detail =
    `\n     app:     ${fromApp.dir} (${fromApp.version})` +
    `\n     package: ${fromPackage.dir} (${fromPackage.version})`;
  if (dedupe.has(name)) {
    console.log(`ok ${name}: two copies on disk, deduplicated by Vite resolve.dedupe${detail}`);
  } else {
    failures++;
    console.log(`!! ${name}: two copies${detail}`);
  }
}

if (failures > 0) {
  console.log(
    `\n${failures} package(s) load twice. Add them to resolve.dedupe in the app's ` +
      `vite.config, or install the package from the registry instead of linking it.`,
  );
  process.exit(1);
}
