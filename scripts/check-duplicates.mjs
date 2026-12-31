#!/usr/bin/env node

// Checks that an app and the @nuagrid2/core it depends on load the same copy of
// React and React DOM.
//
//   node scripts/check-duplicates.mjs <app-dir>
//   pnpm check:duplicates <app-dir>
//
// When an app links a Nuagrid2 checkout ("@nuagrid2/core": "link:..."), the
// package's files live in the checkout, and a bare `import "react"` in them
// resolves from the checkout's own node_modules. The app then holds two copies
// of React: hooks throw "Invalid hook call".
//
// The script resolves each shared package twice, as Node resolves it: from the
// app's root and from the real (symlink-resolved) directory of the app's
// @nuagrid2/core. Two different files fail unless the app's Vite config lists the
// package in `resolve.dedupe`, which makes Vite load the app's copy.
//
// Exit codes: 0 shared or deduplicated, 1 two copies, 2 usage/resolution error.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const SHARED_PACKAGES = ["react", "react-dom"];
const PACKAGE_NAME = "@nuagrid2/core";

function usage(message) {
  if (message) console.error(message);
  console.error("Usage: node scripts/check-duplicates.mjs <app-dir>");
  process.exit(2);
}

const appPathArgument = process.argv[2];
if (!appPathArgument || appPathArgument === "-h" || appPathArgument === "--help") usage();
const appDirectory = resolve(appPathArgument);
const appManifest = join(appDirectory, "package.json");
if (!existsSync(appManifest)) usage(`No package.json in ${appDirectory}`);

function locate(fromDirectory, name) {
  const require = createRequire(join(fromDirectory, "noop.js"));
  let manifest;
  try {
    manifest = require.resolve(`${name}/package.json`);
  } catch {
    return null;
  }
  const real = realpathSync(manifest);
  const { version } = JSON.parse(readFileSync(real, "utf8"));
  return { directory: dirname(real), version };
}

function viteDedupe(directory) {
  const configs = readdirSync(directory).filter((file) => /^vite\.config\.(?:[cm]?[jt]s)$/.test(file));
  const names = new Set();
  for (const file of configs) {
    const text = readFileSync(join(directory, file), "utf8");
    for (const match of text.matchAll(/dedupe\s*:\s*\[([^\]]*)\]/g)) {
      for (const name of match[1].matchAll(/["']([^"']+)["']/g)) names.add(name[1]);
    }
  }
  return names;
}

const corePackage = locate(appDirectory, PACKAGE_NAME);
if (!corePackage) {
  console.error(`${PACKAGE_NAME} is not resolvable from ${appDirectory}. Run the app's install first.`);
  process.exit(2);
}

const isLinked = !corePackage.directory.includes("/node_modules/");
console.log(`App:     ${appDirectory}`);
console.log(`Package: ${corePackage.directory} (${corePackage.version}${isLinked ? ", linked checkout" : ""})`);
console.log();

const dedupe = viteDedupe(appDirectory);
let failureCount = 0;
for (const name of SHARED_PACKAGES) {
  const fromApp = locate(appDirectory, name);
  const fromPackage = locate(corePackage.directory, name);
  if (!fromApp || !fromPackage) {
    const where = !fromApp ? "the app" : "the package";
    console.log(`?  ${name}: not resolvable from ${where}`);
    if (!fromApp) failureCount++;
    continue;
  }
  if (fromApp.directory === fromPackage.directory) {
    console.log(`ok ${name} ${fromApp.version}: one copy`);
    continue;
  }
  const detail =
    `\n     app:     ${fromApp.directory} (${fromApp.version})` +
    `\n     package: ${fromPackage.directory} (${fromPackage.version})`;
  if (dedupe.has(name)) {
    console.log(`ok ${name}: two copies on disk, deduplicated by Vite resolve.dedupe${detail}`);
  } else {
    failureCount++;
    console.log(`!! ${name}: two copies${detail}`);
  }
}

if (failureCount > 0) {
  console.log(
    `\n${failureCount} package(s) load twice. Add them to resolve.dedupe in the app's ` +
      `vite.config, or install the package from the registry instead of linking it.`,
  );
  process.exit(1);
}
