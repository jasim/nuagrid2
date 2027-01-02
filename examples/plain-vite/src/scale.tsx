// How the grid does with very many rows, columns and nested levels, with every row mounted or only
// the rows in view. The page measures itself, so any browser will do. Its address holds the shape
// and how the grid is set up, and each run is a new load of the page, so that one run's memory does
// not count in the next. After the run a button times the scrolls of `scale-scrolls.ts`.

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
import "./scale.css";

/** Who draws the rows, and what the page calls each. */
const MOUNT_MODES = {
  grid: "the grid",
  gridHtml: "the grid's HTML and CSS alone",
  table: "a plain table",
};
type MountMode = keyof typeof MOUNT_MODES;

/** How the grid is set up, by the name of its field in the address. The first option of each is the default. */
const GRID_CHOICES = {
  mountedRows: { label: "mount", options: { all: "every row", reported: "the rows in view" } },
  scroll: { label: "scroll", options: { page: "the page", box: "a box 800 px high" } },
  details: { label: "orders start", options: { expanded: "expanded", collapsed: "collapsed" } },
  server: { label: "lines come", options: { memory: "at once", slow: "from a slow server" } },
};
type GridChoices = {
  readonly [Choice in keyof typeof GRID_CHOICES]: keyof (typeof GRID_CHOICES)[Choice]["options"];
};

type Preset = { readonly name: string; readonly shape: Shape; readonly choices?: Partial<GridChoices> };

/**
 * About four fifths of the most that one Mac (M1 Max) drew within a second, with keys, writes and
 * scrolls then painted within 100 ms, and none in more than 200.
 */
const PRESETS_OF_EVERY_ROW: readonly Preset[] = [
  { name: "Flat", shape: { orders: 4_000, lines: 0, lots: 0, columns: 8 } },
  { name: "Wide", shape: { orders: 190, lines: 0, lots: 0, columns: 200 } },
  { name: "Nested", shape: { orders: 380, lines: 9, lots: 0, columns: 8 } },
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

type Measurement = { readonly name: string; readonly value: string };
/** `"stopped"` once an error was thrown on the page or the rows are gone from it. No figure is shown then. */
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
let measurements: readonly Measurement[] = [];
let runStatus: RunStatus = { at: "running" };

if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) longTasks.push(duration);
  }).observe({ type: "longtask", buffered: true });
}

// React reports here what the grid throws, and then takes the grid off the page. A notice of the browser's own, such as
// "ResizeObserver loop completed with undelivered notifications", has no `error`, and the grid goes on.
window.addEventListener("error", ({ error }) => {
  if (error != null) stopRun(error);
});

flushSync(() => measurementsRoot.render(<Measurements />));
if (shape) {
  void nextPaint()
    .then(() => run(gridBox, shape, mountMode))
    .catch(stopRun);
}

/** Draws `shape`, then uses it as a user would, timing each step to the paint that shows it. */
async function run(box: HTMLElement, shape: Shape, mountMode: MountMode): Promise<void> {
  if (gridChoices.scroll === "box") box.classList.add("grid--scrolls");
  const schema = createScaleSchema(shape);
  const rows = createScaleRows(shape);
  // Copied from a grid that is gone again before the clock starts.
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
  report(
    "Rows · cells",
    `${countRows(shape).toLocaleString()} · ${(countRows(shape) * shape.columns).toLocaleString()}`,
  );
  const { top, bottom } = viewOf(box);
  report("Rows mounted", `${countMountedRows(box).toLocaleString()}, in a view of ${Math.round(bottom - top)} px`);
  report("DOM elements", box.querySelectorAll("*").length.toLocaleString());
  report(mountMode === "grid" ? "React renders" : "Browser parses the HTML", formatMilliseconds(layoutBegan - began));
  report("Browser lays out and paints", formatMilliseconds(painted - layoutBegan));
  report("On screen after", formatMilliseconds(painted - began));

  const focusable = box.querySelector<HTMLElement>("[data-testid=grid][tabindex='0']") ?? box;
  focusable.focus({ preventScroll: true });
  const press = (key: string) => () => {
    const target = document.activeElement ?? focusable;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  await timeToPaint(3, press("ArrowDown")); // The first keys bring the cursor in.
  report("Arrow down", medianAndWorst(await timeToPaint(11, press("ArrowDown"))));
  report("Arrow right", medianAndWorst(await timeToPaint(5, press("ArrowRight"))));
  report("Write one cell", medianAndWorst(await timeToPaint(5, (index) => mounted.write(`Written ${index}`))));
  const scrolled = scrolledElement();
  const height = scrolled.scrollHeight;
  const scrollTimes = await timeToPaint(7, (index) => scrolled.scrollTo(0, (height * (index + 1)) / 8));
  report("Jump down the page", medianAndWorst(scrollTimes));
  scrolled.scrollTo(0, 0);
  report("Long tasks (over 50 ms)", `${longTasks.length}, worst ${formatMilliseconds(Math.max(0, ...longTasks))}`);
  const { memory } = performance as { memory?: { readonly usedJSHeapSize: number } };
  report("JavaScript heap, roughly", memory ? formatMegabytes(memory.usedJSHeapSize) : "not told by this browser");
  expectRowsOnPage();
  if (runStatus.at === "stopped") return;
  runStatus = { at: "finished" };
  measurementsRoot.render(<Measurements />);
}

/** What scrolls the rows: the grid's box, or the page. */
const scrolledElement = (): Element => (gridChoices.scroll === "box" ? gridBox : document.documentElement);

function expectRowsOnPage(): void {
  if (countMountedRows(gridBox) === 0) throw new Error("The rows are gone from the page.");
}

/** Takes away every figure, because those of a grid that stopped are not of the shape that was asked for. The first error is kept, as the later ones can follow from it. */
function stopRun(error: unknown): void {
  if (runStatus.at === "stopped") return;
  runStatus = { at: "stopped", why: String(error) };
  measurements = [];
  measurementsRoot.render(<Measurements />);
}

/** Draws the rows with the grid, every level open. */
function mountWritableGrid(box: HTMLElement, shape: Shape, schema: GridSchema, rows: RowNode[]): MountedRows {
  const { runtime } = mountGrid(box, schema, rows);
  // A line can be written only once it is there, and with a slow server the page does not wait for it.
  const hasLines = shape.lines > 0 && gridChoices.details === "expanded" && gridChoices.server === "memory";
  const path = hasLines ? createChildPath(createRootPath("orders"), "r0", "lines") : createRootPath("orders");
  return {
    write(text) {
      const reply = runtime.writeCells(path, [{ rowKey: "r0", colId: WRITTEN_COLUMN_ID, value: text }]);
      if (!reply.ok) throw new Error(`The write was refused: ${reply.refusal.why}`);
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

/** The time from each of `stepCount` steps to the paint that follows it. */
async function timeToPaint(stepCount: number, step: (index: number) => void): Promise<number[]> {
  const taken: number[] = [];
  for (let index = 0; index < stepCount; index++) {
    const began = performance.now();
    step(index);
    taken.push((await nextPaint()) - began);
  }
  return taken;
}

function report(name: string, value: string): void {
  if (runStatus.at === "stopped") return;
  measurements = [...measurements, { name, value }];
  measurementsRoot.render(<Measurements />);
}

function Measurements() {
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    location.search = String(new URLSearchParams([...fields].map(([name, value]) => [name, String(value)])));
  }
  const formShape = shape ?? PRESETS_OF_EVERY_ROW[0].shape;
  return (
    <aside className="scale">
      <ExampleTitle file="scale.html" />
      {/* In the panel, because beside the grid it would take some of the width that is measured. */}
      <details className="scale__examples">
        <summary>All examples</summary>
        <ExampleLinks current="scale.html" />
      </details>
      <h1>{exampleAt("scale.html").title}</h1>
      <PresetLinks title="Every row mounted" presets={PRESETS_OF_EVERY_ROW} />
      <PresetLinks title="The rows in view mounted" presets={PRESETS_OF_ROWS_IN_VIEW} />
      <form className="scale__shape" onSubmit={onSubmit}>
        <h2>A size of your own</h2>
        {(["orders", "lines", "lots", "columns"] as const).map((field) => (
          <label key={field}>
            {field === "lines" ? "lines each" : field === "lots" ? "lots a line" : field}
            <input
              className="control"
              name={field}
              type="number"
              min={field === "orders" ? 1 : field === "columns" ? 2 : 0}
              defaultValue={formShape[field]}
            />
          </label>
        ))}
        <label>
          draw with
          <select className="control" name="drawer" defaultValue={mountMode}>
            {Object.entries(MOUNT_MODES).map(([each, name]) => (
              <option key={each} value={each}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {Object.entries(GRID_CHOICES).map(([choice, { label, options }]) => (
          <label key={choice}>
            {label}
            <select className="control" name={choice} defaultValue={gridChoices[choice as keyof GridChoices]}>
              {Object.entries(options).map(([each, name]) => (
                <option key={each} value={each}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button type="submit" className="control control--primary">
          Run
        </button>
      </form>
      {shape ? (
        <section className="scale__figures">
          <h2>What it cost</h2>
          <dl className="scale__results">
            {measurements.map(({ name, value }) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
            {runStatus.at !== "running" && (
              <div>
                <dt>Finished</dt>
                <dd>{runStatus.at === "finished" ? "yes" : `no, it stopped: ${runStatus.why}`}</dd>
              </div>
            )}
          </dl>
          {runStatus.at === "finished" && <ScrollTimes />}
          {runStatus.at !== "stopped" && <PageMemoryButton />}
        </section>
      ) : (
        <p>Choose a size to start. With every row mounted, a large one can stop the tab.</p>
      )}
    </aside>
  );
}

function PresetLinks({ title, presets }: { readonly title: string; readonly presets: readonly Preset[] }) {
  return (
    <nav className="scale__presets" aria-label={title}>
      <h2>{title}</h2>
      {presets.map(({ name, shape, choices }) => {
        const address = addressOf(shape, choices);
        return (
          <a key={name} href={address} aria-current={address === location.search ? "page" : undefined}>
            {name}
          </a>
        );
      })}
    </nav>
  );
}

/** Times the scrolls when asked to. It renders before the first and after the last, so its own work is in no step. */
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
  return (
    <section className="scale__scrolls">
      <button type="button" className="control" disabled={isTiming} onClick={() => void time()}>
        {isTiming ? "Scrolling…" : "Time the scrolls"}
      </button>
      {figures.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>One step</th>
              <th>median</th>
              <th>worst</th>
              <th>late frames</th>
              <th>rows mounted, at most</th>
            </tr>
          </thead>
          <tbody>
            {figures.map(({ name, times, lateFrameCount, mostMountedRows, untilLinesCame }) => (
              <tr key={name}>
                <th>
                  {name}, {times.length} {times.length === 1 ? "step" : "steps"}
                  {untilLinesCame !== null &&
                    `. Then the lines in view came after ${formatMilliseconds(untilLinesCame)}`}
                </th>
                <td>{times.length > 0 && `${medianOf(times).toFixed(1)} ms`}</td>
                <td>{times.length > 0 && `${Math.max(...times).toFixed(1)} ms`}</td>
                <td>{lateFrameCount}</td>
                <td>{mostMountedRows.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Asks the browser for all the page's memory, the DOM's too. It answers at its next garbage collection, so it can take a while. */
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
  if (!isAvailable) return <p>This browser does not tell a page its total memory. Chrome&apos;s Task Manager does.</p>;
  async function measure() {
    setAnswer("Waiting for the browser, up to a minute or so…");
    try {
      const { bytes, breakdown } = await measureUserAgentSpecificMemory!.call(performance);
      const parts = breakdown
        .filter((part) => part.bytes > 0)
        .map((part) => `${part.types.join(" and ") || "other"} ${formatMegabytes(part.bytes)}`);
      setAnswer(`${formatMegabytes(bytes)}: ${parts.join(", ")}`);
    } catch (error) {
      setAnswer(`The browser gave no answer: ${String(error)}`);
    }
  }
  return (
    <p>
      <button type="button" className="control" onClick={() => void measure()}>
        Measure page memory
      </button>{" "}
      <span data-measured="page-memory">{answer}</span>
    </p>
  );
}

/** Null when the address names no shape, or one that cannot be drawn. */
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

/** The default stands for a choice that the address leaves out, and for an option that there is not. */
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

const medianAndWorst = (times: readonly number[]): string =>
  `${formatMilliseconds(medianOf(times))}, worst ${formatMilliseconds(Math.max(...times))}`;

const medianOf = (times: readonly number[]): number => [...times].sort((a, b) => a - b)[times.length >> 1];

function formatMilliseconds(milliseconds: number): string {
  return `${Math.round(milliseconds).toLocaleString()} ms`;
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6).toLocaleString()} MB`;
}
