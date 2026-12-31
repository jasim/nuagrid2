#!/usr/bin/env node
// Development loop:
//   - @nuagrid2/core's Vite library build runs in watch mode, rebuilding both
//     public entries (`index` and `react`) plus declarations into dist/.
//   - The plain Vite example runs its dev server. It reads packages/core/src
//     through the `nuagrid2:source` condition, so core edits hot-reload the page
//     immediately; the watch build keeps dist/ current for consumers that
//     resolve the package normally.
//
// Ctrl-C stops both. If either side exits, the other is stopped too.
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PNPM = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const TASKS = [
  {
    label: "core",
    color: "\x1b[35m",
    args: ["--filter", "@nuagrid2/core", "run", "build:watch"],
  },
  {
    label: "app",
    color: "\x1b[36m",
    args: ["--filter", "@nuagrid2/example-plain-vite", "run", "dev"],
  },
];

const useColor = process.stdout.isTTY;
const RESET = useColor ? "\x1b[0m" : "";
const children = [];
let stopping = false;
let exitCode = 0;

function prefixed(stream, label, color) {
  const prefix = `${useColor ? color : ""}[${label}]${RESET} `;
  const lines = readline.createInterface({ input: stream });
  lines.on("line", (line) => {
    process.stdout.write(prefix + line + "\n");
  });
}

function stop(child) {
  if (child.exitCode !== null) return;
  try {
    // The child was started detached, so its process group catches pnpm's
    // Vite child as well.
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) stop(child);
  // Give the children a moment to flush, then leave.
  setTimeout(() => process.exit(exitCode), 400).unref();
}

function start(task) {
  const child = spawn(PNPM, task.args, {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  children.push(child);
  prefixed(child.stdout, task.label, task.color);
  prefixed(child.stderr, task.label, task.color);

  child.on("error", (error) => {
    console.error(`dev: cannot start ${task.label}: ${error.message}`);
    shutdown(1);
  });
  child.on("exit", (code, signal) => {
    if (stopping) return;
    const reason = signal ? `signal ${signal}` : `code ${code ?? 0}`;
    console.error(`dev: ${task.label} exited (${reason}); stopping`);
    shutdown(code ?? 0);
  });
  return child;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log("dev: building @nuagrid2/core in watch mode and serving the example");
console.log("dev: the example reads src/ (nuagrid2:source); dist/ is rebuilt for consumers");
for (const task of TASKS) start(task);
