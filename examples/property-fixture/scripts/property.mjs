#!/usr/bin/env node
// The one way property runs are started, so every run is built, served and
// recorded the same way and can be replayed.
//
// Usage (paths relative to examples/property-fixture):
//
//   node scripts/property.mjs last-runs
//   node scripts/property.mjs short-vitals [--port N] [--no-build]
//   node scripts/property.mjs full [--port N] [--no-build]
//   node scripts/property.mjs test <spec> [?query] [options] [-- bombadil options]
//   node scripts/property.mjs fuzz <spec> [?query] [options] [-- bombadil options]
//   node scripts/property.mjs reproduce <trace.bin> [--port N] [--no-build]
//   node scripts/property.mjs shrink <trace.bin> --property NAME [--port N] [--no-build]
//   node scripts/property.mjs inspect <trace.bin>
//   node scripts/property.mjs trace <trace.bin> [bombadil trace options]
//
// `short-vitals` runs every spec in spec/, two at a time, each just long enough for
// all its rules to have a verdict, and prints one line for each. It finds a grid
// that is broken outright, and a spec that no longer builds, reads the page or
// does what its rules need. `full` is the same with minutes for each spec, to
// find what is rare. Both are costly, so the last of each is recorded, and
// `last-runs` prints when it was, at which commit, and how many commits ago.
//
// Without a query, a spec runs on its page in SPEC_PAGES.
//
// Options:
//   --port N          port for vite preview (default 4630; always --strictPort)
//   --time-limit T    test: run time (default 2m); fuzz: --time-limit-fuzz (default 5m)
//   --app DIR         app package to build and serve, relative to the fixture
//                     (default ".")
//   --url URL         use a server that is already running (no build, no serve);
//                     the query is appended to it
//   --no-build        serve the existing build without building
//   --headed          show full Chrome (default: headless chrome-headless-shell)
//   --keep-going      test: do not pass --exit-on-violation
//   --name NAME       trace base name (default <spec>-<items>-<UTC timestamp>)
//   --property NAME   shrink: the property to shrink against
//
// Options after `--` go to Bombadil and are recorded; the ones a replay must
// repeat (viewport, permissions, instrumentation, virtual time, Chrome
// variant, headers, cookies, allowed URLs) are replayed from the sidecar.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Browser, computeExecutablePath, detectBrowserPlatform, install } from "@puppeteer/browsers";

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRACES = join(FIXTURE, "traces");
const BOMBADIL = join(FIXTURE, "node_modules", ".bin", "bombadil");
const DEFAULT_PORT = 4630;
/** The page of each spec that needs another than the plain one: its query. The README says what each option does. */
const SPEC_PAGES = {
  "editing.ts": "?saves&rows=4",
  "loading.ts": "?held&rows=4",
  "new-rows.ts": "?saves&new-rows&rows=4",
  "scroll.ts": "?rows=12&box",
  "unmount.ts": "?held&rows=4",
};
/**
 * The runs of every spec, and how long each spec has in them. `short-vitals` is
 * just over `REACH_SECONDS` of spec/lib/steps.ts, before which a `reach*` rule
 * cannot fail.
 */
const TIME_LIMITS = { "short-vitals": "65s", full: "5m" };
/** How many specs of such a run go at once. Each is a browser and a Bombadil, so more would take over the machine. */
const SPECS_AT_ONCE = 2;
const BROWSERS = join(FIXTURE, ".browsers");
// Chrome for Testing stable. Change it deliberately: traces replay against
// the build recorded in their sidecar.
const HEADLESS_SHELL_BUILD = "158.0.8127.36";

const DEFAULT_REPLAY_OPTIONS = [
  "--width",
  "1024",
  "--height",
  "768",
  "--device-scale-factor",
  "1",
  "--instrument-javascript",
  "",
];
const REPLAY_FLAGS_WITH_VALUE = new Set([
  "--width",
  "--height",
  "--device-scale-factor",
  "--chrome-grant-permissions",
  "--instrument-javascript",
  "--chrome-virtual-time-policy",
  "--chrome-variant",
  "--header",
  "--cookie",
  "--allow-url",
]);
const REPLAY_FLAGS_BARE = new Set(["--no-sandbox"]);

function usage(message) {
  if (message) console.error("property.mjs: " + message);
  console.error(
    "usage: property.mjs last-runs | short-vitals | full | test|fuzz <spec> [?query] [options] | reproduce|shrink|inspect|trace <trace.bin> [options]",
  );
  process.exit(1);
}

function parseArgs(argv) {
  const out = { positional: [], passthrough: [], flags: {} };
  const withValue = new Set(["--port", "--time-limit", "--app", "--url", "--name", "--property"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      out.passthrough = argv.slice(i + 1);
      break;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals > 0 ? arg.slice(0, equals) : arg;
      if (withValue.has(name)) {
        const value = equals > 0 ? arg.slice(equals + 1) : argv[++i];
        if (value === undefined) usage(name + " needs a value");
        out.flags[name.slice(2)] = value;
      } else if (["--no-build", "--headed", "--keep-going"].includes(name)) {
        out.flags[name.slice(2)] = true;
      } else {
        usage("unknown option " + arg + " (put Bombadil options after --)");
      }
    } else {
      out.positional.push(arg);
    }
  }
  return out;
}

/** Splits Bombadil passthrough options into ones a replay must repeat and the rest. */
function splitReplayOptions(args) {
  const replay = [];
  const other = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (REPLAY_FLAGS_BARE.has(name)) replay.push(arg);
    else if (REPLAY_FLAGS_WITH_VALUE.has(name)) {
      replay.push(arg);
      if (!arg.includes("=")) replay.push(args[++i]);
    } else other.push(arg);
  }
  // Defaults first; Bombadil takes the last value of a repeated flag.
  const given = new Set(replay.filter((arg) => arg.startsWith("--")).map((arg) => arg.split("=")[0]));
  const defaults = [];
  for (let i = 0; i < DEFAULT_REPLAY_OPTIONS.length; i += 2) {
    if (!given.has(DEFAULT_REPLAY_OPTIONS[i])) {
      defaults.push(DEFAULT_REPLAY_OPTIONS[i], DEFAULT_REPLAY_OPTIONS[i + 1]);
    }
  }
  return { replay: defaults.concat(replay), other };
}

function chromeVariantOf(args) {
  let variant = "full";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--chrome-variant") variant = args[++i];
    else if (args[i].startsWith("--chrome-variant=")) {
      variant = args[i].slice("--chrome-variant=".length);
    }
  }
  return variant;
}

async function headlessShell(build = HEADLESS_SHELL_BUILD) {
  if (process.env.CHROME) return { executable: process.env.CHROME, build: null };
  const platform = detectBrowserPlatform();
  if (!platform) throw new Error("chrome-headless-shell has no build for this platform; set CHROME");
  const opts = {
    browser: Browser.CHROMEHEADLESSSHELL,
    buildId: build,
    cacheDir: BROWSERS,
    platform,
  };
  const executable = computeExecutablePath(opts);
  if (!existsSync(executable)) {
    console.error(
      "property.mjs: installing chrome-headless-shell " + build + " into " + relative(process.cwd(), BROWSERS),
    );
    await install(opts);
  }
  return { executable, build };
}

async function chromeFor(variant, recordedBuild) {
  if (variant !== "headless-shell") return { chrome: { variant }, env: process.env };
  const { executable, build } = await headlessShell(recordedBuild ?? HEADLESS_SHELL_BUILD);
  return {
    chrome: { variant, build, executable },
    env: { ...process.env, CHROME: executable },
  };
}

function utcStamp() {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

function run(cmd, args, opts = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { stdio: "inherit", ...opts });
    child.on("exit", (code, signal) => resolvePromise(code ?? (signal ? 1 : 0)));
    child.on("error", (error) => {
      console.error(String(error));
      resolvePromise(1);
    });
  });
}

async function waitFor(url, ms) {
  const deadline = Date.now() + ms;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      last = "HTTP " + response.status;
    } catch (error) {
      last = String(error.cause?.code ?? error);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
  throw new Error("server did not answer at " + url + " (" + last + ")");
}

function stopServer(server) {
  if (server.exitCode !== null) return;
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {
    try {
      server.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
}

async function startServer({ app, port, isBuildNeeded }) {
  const appDir = resolve(FIXTURE, app);
  const vite = ["exec", "vite"];
  if (isBuildNeeded) {
    console.error("property.mjs: building " + (relative(process.cwd(), appDir) || "."));
    const code = await run("pnpm", [...vite, "build", "--logLevel", "warn"], { cwd: appDir });
    if (code !== 0) throw new Error("build failed in " + appDir);
  }
  const server = spawn("pnpm", [...vite, "preview", "--port", String(port), "--strictPort"], {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let output = "";
  server.stdout.on("data", (data) => (output += data));
  server.stderr.on("data", (data) => (output += data));
  let exitCode = null;
  server.on("exit", (code) => (exitCode = code));
  const base = "http://localhost:" + port + "/";
  try {
    await Promise.race([
      waitFor(base, 30000),
      new Promise((_, reject) => {
        const timer = setInterval(() => {
          if (exitCode !== null) {
            clearInterval(timer);
            reject(new Error("vite preview exited (" + exitCode + "):\n" + output));
          }
        }, 100);
      }),
    ]);
  } catch (error) {
    stopServer(server);
    throw error;
  }
  return { base, stop: () => stopServer(server) };
}

async function runWithServer(flags, recorded, query, runWhileServing) {
  if (flags.url) return runWhileServing(flags.url.endsWith("/") ? flags.url : flags.url + "/");
  const server = await startServer({
    app: flags.app ?? recorded?.app ?? ".",
    port: Number(flags.port ?? recorded?.port ?? DEFAULT_PORT),
    isBuildNeeded: !flags["no-isBuildNeeded"],
  });
  const stop = () => server.stop();
  process.on("exit", stop);
  try {
    return await runWhileServing(server.base);
  } finally {
    stop();
  }
}

/** Runs Bombadil and writes what it prints to `logPath`, and to the terminal unless `isQuiet`. */
function bombadil(args, logPath, env = process.env, isQuiet = false) {
  return new Promise((resolvePromise) => {
    const log = logPath ? createWriteStream(logPath) : null;
    const child = spawn(BOMBADIL, args, {
      cwd: FIXTURE,
      env,
      stdio: ["inherit", "pipe", "pipe"],
    });
    child.stdout.on("data", (data) => {
      if (!isQuiet) process.stdout.write(data);
      log?.write(data);
    });
    child.stderr.on("data", (data) => {
      if (!isQuiet) process.stderr.write(data);
      log?.write(data);
    });
    const forward = (signal) => () => child.kill(signal);
    const onInt = forward("SIGINT");
    const onTerm = forward("SIGTERM");
    process.on("SIGINT", onInt);
    process.on("SIGTERM", onTerm);
    child.on("close", (code, signal) => {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
      const exit = code ?? (signal ? 1 : 0);
      if (log) log.end(() => resolvePromise(exit));
      else resolvePromise(exit);
    });
    child.on("error", (error) => {
      console.error("property.mjs: cannot run bombadil: " + error);
      resolvePromise(1);
    });
  });
}

function traceArg(path) {
  if (!path) usage("missing trace file");
  const absolute = resolve(process.cwd(), path);
  if (!existsSync(absolute)) usage("no such trace: " + path);
  return absolute;
}

function readSidecar(trace) {
  const tries = [trace.replace(/\.bin$/, ".args.json")];
  const fuzz = /^(.*)-\d+\.bin$/.exec(trace);
  if (fuzz) tries.push(fuzz[1] + ".args.json");
  const derived = /^(.*?)(\.(min|repro)[^/]*)\.bin$/.exec(trace);
  if (derived) tries.push(derived[1] + ".args.json");
  for (const path of tries) {
    if (existsSync(path)) return { path, data: JSON.parse(readFileSync(path, "utf8")) };
  }
  usage("no sidecar for " + trace + " (looked for " + tries.map((path) => basename(path)).join(", ") + ")");
}

function freshName(dir, base, ext) {
  let name = base + ext;
  for (let i = 2; existsSync(join(dir, name)); i++) name = base + "." + i + ext;
  return join(dir, name);
}

function writeSidecar(path, data, isQuiet = false) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  if (!isQuiet) console.error("property.mjs: arguments recorded in " + relative(process.cwd(), path));
}

async function testOrFuzz(mode, parsed) {
  const [spec, queryArg] = parsed.positional;
  if (!spec) usage("missing spec file");
  const specRel = relative(FIXTURE, resolve(process.cwd(), spec));
  if (!existsSync(join(FIXTURE, specRel))) usage("no such spec: " + spec);
  if (queryArg && !queryArg.startsWith("?")) {
    usage("the query must start with ? (got " + queryArg + ")");
  }

  const { flags } = parsed;
  const query = queryArg ?? SPEC_PAGES[basename(specRel)] ?? "";
  const { chrome, env, replay, other } = await browserFor(parsed);
  return runWithServer(flags, null, query, async (origin) => {
    const { code } = await runSpec({ mode, specRel, query, flags, chrome, env, replay, other }, origin);
    return code;
  });
}

/** The browser a test or fuzz run uses, and Bombadil's options for it. */
async function browserFor({ flags, passthrough }) {
  const { replay, other } = splitReplayOptions(passthrough);
  if (!replay.some((arg) => arg.split("=")[0] === "--chrome-variant")) {
    replay.push("--chrome-variant", flags.headed ? "full" : "headless-shell");
  }
  const variant = chromeVariantOf(replay);
  if (flags.headed && variant === "headless-shell") {
    usage("--headed cannot be used with --chrome-variant headless-shell");
  }

  return { ...(await chromeFor(variant)), replay, other };
}

/** Runs one spec on the page served at `origin`, and records its arguments and log beside its trace. */
async function runSpec({ mode, specRel, query, flags, chrome, env, replay, other, isQuiet = false }, origin) {
  mkdirSync(TRACES, { recursive: true });
  const specName = basename(specRel).replace(/\.[^.]+$/, "");
  const base = flags.name ?? specName + "-" + utcStamp();
  const outPath = freshName(TRACES, base, ".bin");
  const stem = outPath.replace(/\.bin$/, "");
  const port = Number(flags.port ?? DEFAULT_PORT);
  const app = flags.app ?? ".";

  const url = origin + query;
  const head = flags.headed ? [] : ["--headless"];
  let args;
  if (mode === "test") {
    args = [
      "browser",
      "test",
      ...replay,
      ...head,
      ...(flags["keep-going"] ? [] : ["--exit-on-violation"]),
      "--time-limit",
      flags["time-limit"] ?? "2m",
      "--output-path",
      relative(FIXTURE, outPath),
      ...other,
      url,
      specRel,
    ];
  } else {
    args = [
      "browser",
      "fuzz",
      ...replay,
      ...head,
      "--time-limit-fuzz",
      flags["time-limit"] ?? "5m",
      ...(other.some((arg) => arg.split("=")[0] === "--parallelism") ? [] : ["--parallelism", "3"]),
      "--output-path",
      relative(FIXTURE, outPath),
      ...other,
      url,
      specRel,
    ];
  }
  writeSidecar(
    stem + ".args.json",
    {
      mode,
      spec: specRel,
      query,
      url,
      origin,
      port: flags.url ? null : port,
      app: flags.url ? null : app,
      external: flags.url ?? null,
      replayOptions: replay,
      headless: !flags.headed,
      chrome,
      bombadil: args,
      cwd: FIXTURE,
      started: new Date().toISOString(),
    },
    isQuiet,
  );
  if (!isQuiet) console.error("property.mjs: bombadil " + args.join(" "));
  const code = await bombadil(args, stem + ".log", env, isQuiet);
  if (!isQuiet) {
    console.error(
      "property.mjs: trace " +
        relative(process.cwd(), outPath) +
        (mode === "fuzz" ? " (numbered per run)" : "") +
        ", exit " +
        code,
    );
  }
  return { code, stem };
}

/** The runnable specs: every module directly in spec/. */
const allSpecs = () =>
  readdirSync(join(FIXTURE, "spec"))
    .filter((name) => name.endsWith(".ts"))
    .sort();

/** What a run that did not pass says of itself: the rules it broke, or the end of its log. */
function failureIn(log) {
  const violated = [...new Set([...log.matchAll(/^(\S+) was violated:/gm)].map((match) => match[1]))];
  return violated.length > 0
    ? "violated " + violated.join(", ")
    : "did not run:\n" + log.trimEnd().split("\n").slice(-15).join("\n");
}

const git = (...args) =>
  execFileSync("git", args, { cwd: FIXTURE, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** In the git directory that all worktrees share, so that each sees the runs of the others, and none is committed. */
const lastRunsPath = () =>
  join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "property-last-runs.json");
const readLastRuns = () => (existsSync(lastRunsPath()) ? JSON.parse(readFileSync(lastRunsPath(), "utf8")) : {});

function commitsSince(commit) {
  try {
    return git("rev-list", "--count", commit + "..HEAD") + " commits ago";
  } catch {
    return "a commit this repository no longer has";
  }
}

function printLastRuns() {
  const lastRuns = readLastRuns();
  for (const kind of Object.keys(TIME_LIMITS)) {
    const last = lastRuns[kind];
    console.log(
      kind +
        ": " +
        (last === undefined
          ? "never"
          : new Date(last.started).toLocaleString("sv") +
            ", " +
            last.commit.slice(0, 7) +
            (last.hasLocalChanges ? " with local changes" : "") +
            " (" +
            commitsSince(last.commit) +
            "), " +
            (last.failedSpecs.length === 0 ? "passed" : "failed: " + last.failedSpecs.join(", "))),
    );
  }
  return 0;
}

/** Runs every spec for the time of `kind`, `SPECS_AT_ONCE` at a time, and records the run as the last of its kind unless it is interrupted. */
async function runEverySpec(kind, parsed) {
  const isOwnOption = (name) => name === "port" || name === "no-build";
  if (parsed.positional.length > 0 || parsed.passthrough.length > 0 || !Object.keys(parsed.flags).every(isOwnOption)) {
    usage(kind + " runs every spec, and takes only --port and --no-build");
  }
  const flags = { ...parsed.flags, "time-limit": TIME_LIMITS[kind] };
  const browser = await browserFor(parsed);
  const run = {
    started: new Date().toISOString(),
    commit: git("rev-parse", "HEAD"),
    hasLocalChanges: git("status", "--porcelain", "--untracked-files=no") !== "",
  };
  return runWithServer(flags, null, "", async (origin) => {
    const waiting = allSpecs();
    console.error(
      "property.mjs: running " +
        waiting.length +
        " specs for " +
        TIME_LIMITS[kind] +
        " each, " +
        SPECS_AT_ONCE +
        " at a time",
    );
    // A signal ends the specs that are running (see `bombadil`); no other may start after them.
    let isInterrupted = false;
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (isInterrupted = true));
    const results = [];
    const runWaitingSpecs = async () => {
      while (waiting.length > 0 && !isInterrupted) {
        const name = waiting.shift();
        const query = SPEC_PAGES[name] ?? "";
        const { code, stem } = await runSpec(
          { mode: "test", specRel: join("spec", name), query, flags, ...browser, isQuiet: true },
          origin,
        );
        if (isInterrupted) return;
        if (code === 0) console.log("pass  " + name);
        else {
          console.log("FAIL  " + name + "  " + failureIn(readFileSync(stem + ".log", "utf8")));
          console.log("      trace " + relative(process.cwd(), stem + ".bin"));
        }
        results.push({ name, code });
      }
    };
    await Promise.all(Array.from({ length: SPECS_AT_ONCE }, runWaitingSpecs));
    if (isInterrupted) {
      console.error("property.mjs: interrupted, so not recorded");
      return 130;
    }
    const failedSpecs = results.filter(({ code }) => code !== 0).map(({ name }) => name);
    writeFileSync(
      lastRunsPath(),
      JSON.stringify({ ...readLastRuns(), [kind]: { ...run, failedSpecs } }, null, 2) + "\n",
    );
    return Math.max(...results.map(({ code }) => code));
  });
}

async function reproduceOrShrink(mode, parsed) {
  const trace = traceArg(parsed.positional[0]);
  const { data } = readSidecar(trace);
  const { flags } = parsed;
  if (mode === "shrink" && !flags.property) usage("shrink needs --property NAME");

  const traceRel = relative(FIXTURE, trace);
  const stem = trace.replace(/\.bin$/, "");
  const outPath = freshName(dirname(trace), basename(stem) + (mode === "shrink" ? ".min" : ".repro"), ".bin");
  const extra = parsed.passthrough;
  const variant = chromeVariantOf([...(data.replayOptions ?? []), ...extra]);
  if (flags.headed && variant === "headless-shell") {
    usage("this trace was recorded in chrome-headless-shell, which cannot be --headed; pass -- --chrome-variant full");
  }
  const { chrome, env } = await chromeFor(variant, data.chrome?.build ?? undefined);

  return runWithServer(flags, data, data.query ?? "", async (origin) => {
    const url = origin + (data.query ?? "");
    const head = data.headless === false || flags.headed ? [] : ["--headless"];
    const recorded = data.replayOptions ?? [];
    const args =
      mode === "reproduce"
        ? [
            "browser",
            "test",
            ...recorded,
            ...head,
            "--reproduce",
            traceRel,
            "--output-path",
            relative(FIXTURE, outPath),
            ...extra,
            url,
            data.spec,
          ]
        : [
            "browser",
            "shrink",
            ...recorded,
            ...head,
            "--trace",
            traceRel,
            "--property",
            flags.property,
            "--output-path",
            relative(FIXTURE, outPath),
            ...extra,
            url,
            data.spec,
          ];
    const outStem = outPath.replace(/\.bin$/, "");
    writeSidecar(outStem + ".args.json", {
      ...data,
      mode,
      source: traceRel,
      url,
      origin,
      chrome,
      bombadil: args,
      port: flags.url ? null : Number(flags.port ?? data.port ?? DEFAULT_PORT),
      started: new Date().toISOString(),
    });
    console.error("property.mjs: bombadil " + args.join(" "));
    const code = await bombadil(args, outStem + ".log", env);
    console.error("property.mjs: " + mode + " wrote " + relative(process.cwd(), outPath) + ", exit " + code);
    return code;
  });
}

async function main() {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === "inspect" || sub === "trace") {
    const [file, ...more] = rest;
    const tail = more[0] === "--" ? more.slice(1) : more;
    const args = sub === "inspect" ? ["browser", "inspect"] : ["trace"];
    return bombadil([...args, relative(FIXTURE, traceArg(file)), ...tail]);
  }
  const parsed = parseArgs(rest);
  switch (sub) {
    case "last-runs":
      return printLastRuns();
    case "short-vitals":
    case "full":
      return runEverySpec(sub, parsed);
    case "test":
    case "fuzz":
      return testOrFuzz(sub, parsed);
    case "reproduce":
    case "shrink":
      return reproduceOrShrink(sub, parsed);
    default:
      usage(sub ? "unknown subcommand " + sub : "missing subcommand");
  }
}

main().then(
  (code) => process.exit(code ?? 0),
  (error) => {
    console.error("property.mjs: " + (error?.message ?? error));
    process.exit(1);
  },
);
