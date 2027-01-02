// Benchmark page for large grids: configurable row, column, and nesting sizes, with all rows mounted
// or only visible rows mounted. URL query parameters hold the run configuration so each run starts
// in a fresh page load without memory carried over from a prior run.

import { useEffect, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "@nuagrid2/core/index.css";
import {
  createChildPath,
  createGridRuntime,
  createInMemoryDataSource,
  deviceTimeZone,
  GridRuntimeProvider,
  NuagridRoot,
  createRootPath,
  setDisplayTimeZone,
  type GridSchema,
  type RowNode,
} from "@nuagrid2/core/react";
import { ExampleLinks, ExampleTitle } from "./example-page";
import { exampleAt } from "./examples";
import { mountHtml, tableHtml, type MountedRows } from "./scale-baselines";
import { countRows, createScaleRows, createScaleSchema, WRITTEN_COLUMN_ID, type Shape } from "./scale-rows";
import { countMountedRows, nextPaint, timeScrolls, viewOf, type ScrollFigure } from "./scale-scrolls";
import { createSlowServer } from "./scale-server";
import "./playground.css";
import "./scale.css";

/** Renderer options keyed by their URL query parameter value. */
const MOUNT_MODES = {
  grid: "Nuagrid",
  gridHtml: "Nuagrid HTML & CSS",
  table: "Plain HTML table",
};
type MountMode = keyof typeof MOUNT_MODES;

/** Grid configuration options keyed by URL query parameter name. The first option is the default. */
const GRID_CHOICES = {
  mountedRows: { label: "Mount", options: { all: "All rows", reported: "Visible rows only" } },
  scroll: { label: "Scroll container", options: { page: "Page", box: "800 px container" } },
  details: { label: "Initial details", options: { expanded: "Expanded", collapsed: "Collapsed" } },
  server: { label: "Line source", options: { memory: "In memory", slow: "Simulated slow server" } },
};
type GridChoices = {
  readonly [Choice in keyof typeof GRID_CHOICES]: keyof (typeof GRID_CHOICES)[Choice]["options"];
};

type Preset = { readonly name: string; readonly shape: Shape; readonly choices?: Partial<GridChoices> };

/**
 * Roughly four-fifths of the maximum sizes that painted within 1 s on an M1 Max,
 * with subsequent key, write, and scroll paints under 100 ms median and 200 ms worst.
 */
const PRESETS_OF_EVERY_ROW: readonly Preset[] = [
  { name: "Flat (4,000)", shape: { orders: 4_000, lines: 0, lots: 0, columns: 8 } },
  { name: "Wide (200 cols)", shape: { orders: 190, lines: 0, lots: 0, columns: 200 } },
  { name: "Nested (3,800)", shape: { orders: 380, lines: 9, lots: 0, columns: 8 } },
  { name: "Three levels", shape: { orders: 64, lines: 10, lots: 4, columns: 8 } },
];

const ROWS_IN_VIEW = { mountedRows: "reported", scroll: "box" } as const;
const PRESETS_OF_ROWS_IN_VIEW: readonly Preset[] = [
  { name: "100,000 rows", shape: { orders: 100_000, lines: 0, lots: 0, columns: 8 }, choices: ROWS_IN_VIEW },
  { name: "1,000,000 rows", shape: { orders: 1_000_000, lines: 0, lots: 0, columns: 8 }, choices: ROWS_IN_VIEW },
  {
    name: "100,000 expanded orders",
    shape: { orders: 100_000, lines: 9, lots: 0, columns: 8 },
    choices: ROWS_IN_VIEW,
  },
  {
    name: "Slow server",
    shape: { orders: 20_000, lines: 9, lots: 0, columns: 8 },
    choices: { ...ROWS_IN_VIEW, server: "slow" },
  },
];

type TimingPair = { readonly median: string; readonly worst: string };
type BenchmarkResults = {
  readonly rows?: string;
  readonly cells?: string;
  readonly rowsMounted?: string;
  readonly viewportHeight?: string;
  readonly domElements?: string;
  readonly renderTime?: string;
  readonly paintTime?: string;
  readonly totalMountTime?: string;
  readonly jsHeap?: string;
  readonly arrowDown?: TimingPair;
  readonly arrowRight?: TimingPair;
  readonly writeCell?: TimingPair;
  readonly jumpScroll?: TimingPair;
  readonly longTaskCount?: string;
  readonly longTaskWorst?: string;
};

/** `"stopped"` after an uncaught error or if the rows disappear from the page; figures are cleared then. */
type RunStatus =
  { readonly at: "running" } | { readonly at: "finished" } | { readonly at: "stopped"; readonly why: string };

type PageMemory = {
  readonly bytes: number;
  readonly breakdown: readonly { readonly bytes: number; readonly types: readonly string[] }[];
};

setDisplayTimeZone(deviceTimeZone());

const shape = shapeInAddress();
const mountMode = mountModeInAddress();
const gridChoices = gridChoicesInAddress();
const gridBox = document.getElementById("grid")!;
const measurementsRoot = createRoot(document.getElementById("measurements")!);
const longTasks: number[] = [];
let results: BenchmarkResults = {};
let runStatus: RunStatus = { at: "running" };

if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) longTasks.push(duration);
  }).observe({ type: "longtask", buffered: true });
}

// React reports uncaught grid errors to window.error and unmounts the grid. Browser notices without
// an `error` object (such as ResizeObserver loop notifications) do not stop the benchmark.
window.addEventListener("error", ({ error }) => {
  if (error != null) stopRun(error);
});

flushSync(() => measurementsRoot.render(<Measurements />));
if (shape) {
  void nextPaint()
    .then(() => run(gridBox, shape, mountMode))
    .catch(stopRun);
}

/** Mounts `shape` and times initial paint, keyboard navigation, cell writes, and scrolling. */
async function run(box: HTMLElement, shape: Shape, mountMode: MountMode): Promise<void> {
  if (gridChoices.scroll === "box") box.classList.add("grid--scrolls");
  const schema = createScaleSchema(shape);
  const rows = createScaleRows(shape);
  // Capture HTML markup from a temporary grid that is unmounted before timing starts.
  const gridHtml = mountMode === "gridHtml" ? copyGridHtml(box, schema, rows) : null;
  await nextPaint();
  longTasks.length = 0;

  const began = performance.now();
  const mounted =
    mountMode === "grid"
      ? mountWritableGrid(box, shape, schema, rows)
      : mountHtml(box, gridHtml ?? tableHtml(rows, schema), shape.lines ? 1 : 0);
  const layoutBegan = performance.now();
  const painted = await nextPaint();
  const { top, bottom } = viewOf(box);
  const totalRows = countRows(shape);
  record({
    rows: totalRows.toLocaleString(),
    cells: (totalRows * shape.columns).toLocaleString(),
    rowsMounted: countMountedRows(box).toLocaleString(),
    viewportHeight: `${Math.round(bottom - top)} px`,
    domElements: box.querySelectorAll("*").length.toLocaleString(),
    renderTime: formatMilliseconds(layoutBegan - began),
    paintTime: formatMilliseconds(painted - layoutBegan),
    totalMountTime: formatMilliseconds(painted - began),
  });

  const focusable = box.querySelector<HTMLElement>("[data-testid=grid][tabindex='0']") ?? box;
  focusable.focus({ preventScroll: true });
  const press = (key: string) => () => {
    const target = document.activeElement ?? focusable;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  await timeToPaint(3, press("ArrowDown")); // Move cursor into the rows before timing.
  record({ arrowDown: summarizeTimes(await timeToPaint(11, press("ArrowDown"))) });
  record({ arrowRight: summarizeTimes(await timeToPaint(5, press("ArrowRight"))) });
  record({ writeCell: summarizeTimes(await timeToPaint(5, (index) => mounted.write(`Written ${index}`))) });

  const scrolled = scrolledElement();
  const height = scrolled.scrollHeight;
  const scrollTimes = await timeToPaint(7, (index) => scrolled.scrollTo(0, (height * (index + 1)) / 8));
  scrolled.scrollTo(0, 0);

  const { memory } = performance as { memory?: { readonly usedJSHeapSize: number } };
  record({
    jumpScroll: summarizeTimes(scrollTimes),
    longTaskCount: String(longTasks.length),
    longTaskWorst: formatMilliseconds(Math.max(0, ...longTasks)),
    jsHeap: memory ? formatMegabytes(memory.usedJSHeapSize) : "Not reported",
  });

  expectRowsOnPage();
  if (runStatus.at === "stopped") return;
  runStatus = { at: "finished" };
  measurementsRoot.render(<Measurements />);
}

/** Returns the scrollable container for the current run: the 800 px box or the document. */
const scrolledElement = (): Element => (gridChoices.scroll === "box" ? gridBox : document.documentElement);

function expectRowsOnPage(): void {
  if (countMountedRows(gridBox) === 0) throw new Error("No rows are mounted on the page.");
}

/** Clears all figures after a failure so partial timings are never mistaken for a completed run. */
function stopRun(error: unknown): void {
  if (runStatus.at === "stopped") return;
  runStatus = { at: "stopped", why: String(error) };
  results = {};
  measurementsRoot.render(<Measurements />);
}

/** Mounts a writable Nuagrid instance for `shape`. */
function mountWritableGrid(box: HTMLElement, shape: Shape, schema: GridSchema, rows: RowNode[]): MountedRows {
  const { runtime } = mountGrid(box, schema, rows);
  const hasLines = shape.lines > 0 && gridChoices.details === "expanded" && gridChoices.server === "memory";
  const path = hasLines ? createChildPath(createRootPath("orders"), "r0", "lines") : createRootPath("orders");
  return {
    write(text) {
      const reply = runtime.writeCells(path, [{ rowKey: "r0", colId: WRITTEN_COLUMN_ID, value: text }]);
      if (!reply.ok) throw new Error(`Write refused: ${reply.refusal.why}`);
    },
  };
}

function mountGrid(box: HTMLElement, schema: GridSchema, rows: RowNode[]) {
  const inMemory = createInMemoryDataSource(rows);
  const runtime = createGridRuntime({
    schema,
    dataSource:
      gridChoices.server === "slow" ? createSlowServer(inMemory, createRootPath(schema.rootLevelName)) : inMemory,
    areDetailsExpandedByDefault: gridChoices.details === "expanded",
    mountedRows: gridChoices.mountedRows,
  });
  const root = createRoot(box);
  flushSync(() =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
      </GridRuntimeProvider>,
    ),
  );
  return { runtime, root };
}

function copyGridHtml(box: HTMLElement, schema: GridSchema, rows: RowNode[]): string {
  const { runtime, root } = mountGrid(box, schema, rows);
  const html = box.innerHTML;
  root.unmount();
  runtime.dispose();
  return html;
}

/** Measures the duration from each step to the subsequent paint. */
async function timeToPaint(stepCount: number, step: (index: number) => void): Promise<number[]> {
  const taken: number[] = [];
  for (let index = 0; index < stepCount; index++) {
    const began = performance.now();
    step(index);
    taken.push((await nextPaint()) - began);
  }
  return taken;
}

function record(patch: Partial<BenchmarkResults>): void {
  if (runStatus.at === "stopped") return;
  results = { ...results, ...patch };
  measurementsRoot.render(<Measurements />);
}

function Measurements() {
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    location.search = String(new URLSearchParams([...fields].map(([name, value]) => [name, String(value)])));
  }
  const formShape = shape ?? PRESETS_OF_EVERY_ROW[0].shape;
  const page = exampleAt("scale.html");
  const statusLabel =
    runStatus.at === "running" ? "Running…" : runStatus.at === "finished" ? "Finished" : `Stopped (${runStatus.why})`;
  return (
    <section className="scale" aria-label={page.title}>
      <ExampleTitle file="scale.html" />
      <header className="scale__header">
        <div className="scale__title-row">
          <div>
            <h1>{page.title}</h1>
            <p className="scale__summary">{page.summary}</p>
          </div>
          {/* Collapsible navigation keeps full viewport width available for the measured grid below. */}
          <details className="scale__examples">
            <summary className="control">All examples</summary>
            <div className="scale__examples-menu">
              <ExampleLinks current="scale.html" />
            </div>
          </details>
        </div>
      </header>

      <div className="scale__controls">
        <div className="scale__preset-groups">
          <PresetLinks title="All rows mounted" presets={PRESETS_OF_EVERY_ROW} />
          <PresetLinks title="Visible rows only (800 px container)" presets={PRESETS_OF_ROWS_IN_VIEW} />
        </div>

        <form className="scale__shape" onSubmit={onSubmit}>
          <h2>Custom size</h2>
          <div className="scale__fields">
            {(["orders", "lines", "lots", "columns"] as const).map((field) => (
              <label key={field} className="scale__field">
                <span>
                  {field === "orders"
                    ? "Orders"
                    : field === "lines"
                      ? "Lines per order"
                      : field === "lots"
                        ? "Lots per line"
                        : "Columns"}
                </span>
                <input
                  className="control"
                  name={field}
                  type="number"
                  min={field === "orders" ? 1 : field === "columns" ? 2 : 0}
                  defaultValue={formShape[field]}
                />
              </label>
            ))}
            <label className="scale__field">
              <span>Renderer</span>
              <select className="control" name="drawer" defaultValue={mountMode}>
                {Object.entries(MOUNT_MODES).map(([each, name]) => (
                  <option key={each} value={each}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {Object.entries(GRID_CHOICES).map(([choice, { label, options }]) => (
              <label key={choice} className="scale__field">
                <span>{label}</span>
                <select className="control" name={choice} defaultValue={gridChoices[choice as keyof GridChoices]}>
                  {Object.entries(options).map(([each, name]) => (
                    <option key={each} value={each}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="scale__actions">
            <button type="submit" className="control control--primary">
              Run benchmark
            </button>
            {!shape ? (
              <p className="scale__hint">
                Pick a preset or click Run benchmark to start. Mounting tens of thousands of rows with All rows enabled
                can freeze the tab.
              </p>
            ) : null}
          </div>
        </form>
      </div>

      {shape ? (
        <section className="scale__figures" aria-label="Results">
          <h2>Results</h2>
          {runStatus.at === "stopped" ? (
            <p className="scale__error">Benchmark stopped: {runStatus.why}</p>
          ) : (
            <div className="scale__tables">
              <table className="scale__table">
                <thead>
                  <tr>
                    <th>Mount and memory</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th>Status</th>
                    <td className="num">{statusLabel}</td>
                  </tr>
                  <tr>
                    <th>Rows</th>
                    <td className="num">{results.rows ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>Cells</th>
                    <td className="num">{results.cells ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>Rows mounted</th>
                    <td className="num">{results.rowsMounted ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>Viewport height</th>
                    <td className="num">{results.viewportHeight ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>DOM elements</th>
                    <td className="num">{results.domElements ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>{mountMode === "grid" ? "React render" : "HTML parse"}</th>
                    <td className="num">{results.renderTime ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>Layout and paint</th>
                    <td className="num">{results.paintTime ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>Time to paint</th>
                    <td className="num">{results.totalMountTime ?? "—"}</td>
                  </tr>
                  <tr>
                    <th>JS heap</th>
                    <td className="num">{results.jsHeap ?? "—"}</td>
                  </tr>
                </tbody>
              </table>

              <div className="scale__timing-column">
                <table className="scale__table">
                  <thead>
                    <tr>
                      <th>Interaction</th>
                      <th className="num">Median</th>
                      <th className="num">Worst</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th>ArrowDown</th>
                      <td className="num">{results.arrowDown?.median ?? "—"}</td>
                      <td className="num">{results.arrowDown?.worst ?? "—"}</td>
                    </tr>
                    <tr>
                      <th>ArrowRight</th>
                      <td className="num">{results.arrowRight?.median ?? "—"}</td>
                      <td className="num">{results.arrowRight?.worst ?? "—"}</td>
                    </tr>
                    <tr>
                      <th>Write cell</th>
                      <td className="num">{results.writeCell?.median ?? "—"}</td>
                      <td className="num">{results.writeCell?.worst ?? "—"}</td>
                    </tr>
                    <tr>
                      <th>Jump scroll</th>
                      <td className="num">{results.jumpScroll?.median ?? "—"}</td>
                      <td className="num">{results.jumpScroll?.worst ?? "—"}</td>
                    </tr>
                  </tbody>
                </table>

                <table className="scale__table">
                  <thead>
                    <tr>
                      <th>Long tasks (&gt; 50 ms)</th>
                      <th className="num">Count</th>
                      <th className="num">Worst</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th>During run</th>
                      <td className="num">{results.longTaskCount ?? "—"}</td>
                      <td className="num">{results.longTaskWorst ?? "—"}</td>
                    </tr>
                  </tbody>
                </table>

                <div className="scale__extra-actions">
                  {runStatus.at === "finished" ? <ScrollTimes /> : null}
                  <PageMemoryButton />
                </div>
              </div>
            </div>
          )}
        </section>
      ) : null}
    </section>
  );
}

function PresetLinks({ title, presets }: { readonly title: string; readonly presets: readonly Preset[] }) {
  return (
    <nav className="scale__presets" aria-label={title}>
      <h2>{title}</h2>
      <div className="scale__preset-list">
        {presets.map(({ name, shape, choices }) => {
          const address = addressOf(shape, choices);
          return (
            <a key={name} href={address} aria-current={address === location.search ? "page" : undefined}>
              {name}
            </a>
          );
        })}
      </div>
    </nav>
  );
}

/** Runs the four scroll benchmarks on demand and renders their results in aligned columns. */
function ScrollTimes() {
  const [isTiming, setIsTiming] = useState(false);
  const [figures, setFigures] = useState<readonly ScrollFigure[]>([]);
  async function time() {
    setIsTiming(true);
    setFigures([]);
    try {
      const timed = await timeScrolls(gridBox, scrolledElement());
      expectRowsOnPage();
      setFigures(timed);
    } catch (error) {
      stopRun(error);
    }
    setIsTiming(false);
  }
  const hasSlowLines = figures.some((figure) => figure.untilLinesCame !== null);
  return (
    <div className="scale__scrolls">
      <button type="button" className="control" disabled={isTiming} onClick={() => void time()}>
        {isTiming ? "Measuring scrolls…" : "Measure scrolling"}
      </button>
      {figures.length > 0 ? (
        <table className="scale__table">
          <thead>
            <tr>
              <th>Scroll</th>
              <th className="num">Steps</th>
              <th className="num">Median</th>
              <th className="num">Worst</th>
              <th className="num">Late frames</th>
              <th className="num">Max mounted</th>
              {hasSlowLines ? <th className="num">Lines loaded</th> : null}
            </tr>
          </thead>
          <tbody>
            {figures.map(({ name, times, lateFrameCount, mostMountedRows, untilLinesCame }) => (
              <tr key={name}>
                <th>{name}</th>
                <td className="num">{times.length}</td>
                <td className="num">{times.length > 0 ? `${medianOf(times).toFixed(1)} ms` : "—"}</td>
                <td className="num">{times.length > 0 ? `${Math.max(...times).toFixed(1)} ms` : "—"}</td>
                <td className="num">{lateFrameCount}</td>
                <td className="num">{mostMountedRows.toLocaleString()}</td>
                {hasSlowLines ? (
                  <td className="num">{untilLinesCame !== null ? formatMilliseconds(untilLinesCame) : "—"}</td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

/** Queries Chrome's `measureUserAgentSpecificMemory` when available in a cross-origin isolated context. */
function PageMemoryButton() {
  const [answer, setAnswer] = useState<string | null>(null);
  const [isAvailable, setIsAvailable] = useState(false);
  const { measureUserAgentSpecificMemory } = performance as {
    measureUserAgentSpecificMemory?: () => Promise<PageMemory>;
  };
  useEffect(
    () => setIsAvailable(crossOriginIsolated && measureUserAgentSpecificMemory !== undefined),
    [measureUserAgentSpecificMemory],
  );
  if (!isAvailable) {
    return (
      <p className="scale__memory-note">
        This browser does not expose total page memory to scripts. Use Chrome&apos;s Task Manager to inspect tab memory.
      </p>
    );
  }
  async function measure() {
    setAnswer("Waiting for browser garbage collection (up to ~1 minute)…");
    try {
      const { bytes, breakdown } = await measureUserAgentSpecificMemory!.call(performance);
      const parts = breakdown
        .filter((part) => part.bytes > 0)
        .map((part) => `${part.types.join(" and ") || "other"} ${formatMegabytes(part.bytes)}`);
      setAnswer(`${formatMegabytes(bytes)} (${parts.join(", ")})`);
    } catch (error) {
      setAnswer(`Measurement failed: ${String(error)}`);
    }
  }
  return (
    <div className="scale__memory">
      <button type="button" className="control" onClick={() => void measure()}>
        Measure total memory
      </button>
      {answer ? <span data-measured="page-memory">{answer}</span> : null}
    </div>
  );
}

/** Returns null when the URL has no valid shape parameters. */
function shapeInAddress(): Shape | null {
  const fields = new URLSearchParams(location.search);
  const sizeOf = (name: keyof Shape) => Number(fields.get(name) ?? 0);
  const shape = { orders: sizeOf("orders"), lines: sizeOf("lines"), lots: sizeOf("lots"), columns: sizeOf("columns") };
  const areWhole = Object.values(shape).every((size) => Number.isInteger(size) && size >= 0);
  return areWhole && shape.orders >= 1 && shape.columns >= 2 ? shape : null;
}

function mountModeInAddress(): MountMode {
  const asked = new URLSearchParams(location.search).get("drawer");
  return asked === "gridHtml" || asked === "table" ? asked : "grid";
}

/** Reads grid choices from URL query parameters, falling back to each option's default. */
function gridChoicesInAddress(): GridChoices {
  const fields = new URLSearchParams(location.search);
  const chosen = Object.entries(GRID_CHOICES).map(([choice, { options }]) => {
    const asked = fields.get(choice);
    return [choice, asked !== null && Object.hasOwn(options, asked) ? asked : Object.keys(options)[0]];
  });
  return Object.fromEntries(chosen) as GridChoices;
}

function addressOf(shape: Shape, choices: Partial<GridChoices> = {}): string {
  const fields = Object.entries({ ...shape, ...choices }).map(([name, value]) => [name, String(value)]);
  return `?${new URLSearchParams(fields)}`;
}

const summarizeTimes = (times: readonly number[]): TimingPair => ({
  median: formatMilliseconds(medianOf(times)),
  worst: formatMilliseconds(Math.max(...times)),
});

const medianOf = (times: readonly number[]): number => [...times].sort((a, b) => a - b)[times.length >> 1];

function formatMilliseconds(milliseconds: number): string {
  return `${Math.round(milliseconds).toLocaleString()} ms`;
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6).toLocaleString()} MB`;
}
