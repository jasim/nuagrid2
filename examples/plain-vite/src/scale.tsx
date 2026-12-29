// How the grid does with very many rows, columns and nested levels, with all of them on the page or
// only the rows in view. The page measures itself, so any browser will do. Its address holds the shape, and each run is a new
// load of the page, so that one run's memory does not count in the next.

import { useEffect, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "@strata/core/index.css";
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
} from "@strata/core/react";
import { mountHtml, tableHtml, type MountedRows } from "./scale-baselines";
import { countRows, createScaleRows, createScaleSchema, WRITTEN_COLUMN_ID, type Shape } from "./scale-rows";
import { createSlowServer } from "./scale-server";
import "./scale.css";

/**
 * About four fifths of the most that one Mac (M1 Max) drew within a second, with keys, writes and
 * scrolls then painted within 100 ms, and none in more than 200.
 */
const PRESETS: readonly { readonly name: string; readonly shape: Shape }[] = [
  { name: "Flat", shape: { orders: 4_000, lines: 0, lots: 0, columns: 8 } },
  { name: "Wide", shape: { orders: 190, lines: 0, lots: 0, columns: 200 } },
  { name: "Nested", shape: { orders: 380, lines: 9, lots: 0, columns: 8 } },
  { name: "Three levels", shape: { orders: 64, lines: 10, lots: 4, columns: 8 } },
];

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
type GridChoice = keyof typeof GRID_CHOICES;

type Measurement = { readonly name: string; readonly value: string };
type PageMemory = {
  readonly bytes: number;
  readonly breakdown: readonly { readonly bytes: number; readonly types: readonly string[] }[];
};

setDisplayTimeZone(deviceTimeZone());

const shape = shapeInAddress();
const mountMode = mountModeInAddress();
const choiceInAddress = (choice: GridChoice) => new URLSearchParams(location.search).get(choice);
const measurementsRoot = createRoot(document.getElementById("measurements")!);
const longTasks: number[] = [];
let measurements: readonly Measurement[] = [];

if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) longTasks.push(duration);
  }).observe({ type: "longtask", buffered: true });
}

flushSync(() => measurementsRoot.render(<Measurements />));
if (shape) void nextPaint().then(() => run(shape, mountMode));

/** Draws `shape`, then uses it as a user would, timing each step to the paint that shows it. */
async function run(shape: Shape, mountMode: MountMode): Promise<void> {
  const box = document.getElementById("grid")!;
  if (choiceInAddress("scroll") === "box") box.classList.add("grid--scrolls");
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
  const scrolled = choiceInAddress("scroll") === "box" ? box : document.documentElement;
  const height = scrolled.scrollHeight;
  const scrollTimes = await timeToPaint(7, (index) => scrolled.scrollTo(0, (height * (index + 1)) / 8));
  report("Jump down the page", medianAndWorst(scrollTimes));
  scrolled.scrollTo(0, 0);
  report("Long tasks (over 50 ms)", `${longTasks.length}, worst ${formatMilliseconds(Math.max(0, ...longTasks))}`);
  const { memory } = performance as { memory?: { readonly usedJSHeapSize: number } };
  report("JavaScript heap, roughly", memory ? formatMegabytes(memory.usedJSHeapSize) : "not told by this browser");
  report("Finished", "yes");
}

/** Draws the rows with the grid, every level open. */
function mountWritableGrid(box: HTMLElement, shape: Shape, schema: GridSchema, rows: RowNode[]): MountedRows {
  const { runtime } = mountGrid(box, schema, rows);
  // A line can be written only once it is there, and with a slow server the page does not wait for it.
  const hasLines =
    shape.lines > 0 && choiceInAddress("details") !== "collapsed" && choiceInAddress("server") !== "slow";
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
      choiceInAddress("server") === "slow"
        ? createSlowServer(inMemory, createRootPath(schema.rootLevelName))
        : inMemory,
    areDetailsExpandedByDefault: choiceInAddress("details") !== "collapsed",
    mountedRows: choiceInAddress("mountedRows") === "reported" ? "reported" : "all",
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

/** When the next frame is laid out and painted: a message sent from its callback arrives after both. */
function nextPaint(): Promise<number> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        resolve(performance.now());
      };
      port2.postMessage(null);
    }),
  );
}

function report(name: string, value: string): void {
  measurements = [...measurements, { name, value }];
  measurementsRoot.render(<Measurements />);
}

function Measurements() {
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    location.search = String(new URLSearchParams([...fields].map(([name, value]) => [name, String(value)])));
  }
  const formShape = shape ?? PRESETS[0].shape;
  return (
    <aside className="scale">
      <nav className="scale__presets">
        {PRESETS.map(({ name, shape }) => (
          <a key={name} href={addressOf(shape)}>
            {name}
          </a>
        ))}
      </nav>
      <form className="scale__shape" onSubmit={onSubmit}>
        {(["orders", "lines", "lots", "columns"] as const).map((field) => (
          <label key={field}>
            {field === "lines" ? "lines each" : field === "lots" ? "lots a line" : field}
            <input
              name={field}
              type="number"
              min={field === "orders" ? 1 : field === "columns" ? 2 : 0}
              defaultValue={formShape[field]}
            />
          </label>
        ))}
        <label>
          draw with
          <select name="drawer" defaultValue={mountMode}>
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
            <select name={choice} defaultValue={choiceInAddress(choice as GridChoice) ?? undefined}>
              {Object.entries(options).map(([each, name]) => (
                <option key={each} value={each}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button type="submit">Run</button>
      </form>
      {shape ? (
        <>
          <dl className="scale__results">
            {measurements.map(({ name, value }) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <PageMemoryButton />
        </>
      ) : (
        <p>With every row mounted a large shape can stop the tab. Choose one to start.</p>
      )}
    </aside>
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
      <button type="button" onClick={() => void measure()}>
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

function addressOf(shape: Shape): string {
  return `?${new URLSearchParams(Object.entries(shape).map(([name, size]) => [name, String(size)]))}`;
}

function medianAndWorst(times: readonly number[]): string {
  const sorted = [...times].sort((a, b) => a - b);
  return `${formatMilliseconds(sorted[sorted.length >> 1])}, worst ${formatMilliseconds(sorted[sorted.length - 1])}`;
}

function formatMilliseconds(milliseconds: number): string {
  return `${Math.round(milliseconds).toLocaleString()} ms`;
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6).toLocaleString()} MB`;
}
