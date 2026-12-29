// @vitest-environment happy-dom
// Any list, scrolled and walked by keys through the real component, in a grid that mounts only the rows in view.
//
// The judge knows every row of the data and how tall it is, and nothing of ranges or estimates. From one row that it
// finds on the page it reckons which rows the window shows. It has no JSX, because the slow suites are `.fc.test.ts`.
import fc from "fast-check";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LevelPath, RowId } from "../core/shared";
import { layOutPage, type PageLayout } from "../../testing/page-layout";
import {
  addExpansionControl,
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  text,
  type GridSchema,
} from "./index";

// A list of 6,000,000 px would be too long for this suite, so each generated list says how tall it may be drawn.
const limit = vi.hoisted(() => ({ tallestDrawnList: 0 }));
vi.mock("./internal/tall-list", async (importActual) => ({
  ...(await importActual<typeof import("./internal/tall-list")>()),
  get TALLEST_DRAWN_LIST() {
    return limit.tallestDrawnList;
  },
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WINDOW_HEIGHT = 800;
const HEADER_HEIGHT = 30;
const ORDER_COUNT = 300;
/** The label and the header above the lines of an order. */
const HEADING_HEIGHT = 50;
/** The page is told with an error of up to 0.125 px, and a page key takes a row that is up to 0.5 px too far. */
const TOLERANCE = 1;

const customer = text({ id: "customer", name: "Customer" });
const schema: GridSchema = {
  rootLevelName: "orders",
  levels: {
    orders: {
      name: "orders",
      rowHeaderColumn: "none",
      childLevels: ["lines"],
      options: {},
      columns: [addExpansionControl(customer)],
    },
    lines: { name: "lines", rowHeaderColumn: "none", childLevels: [], options: {}, columns: [customer] },
  },
};

type GeneratedList = {
  /** Stretches of orders with as many lines each. They are repeated to the end of the list, or the last one goes on to it. */
  readonly stretches: readonly { readonly orderCount: number; readonly lineCount: number }[];
  readonly areStretchesRepeated: boolean;
  /** Repeated over all rows, orders and lines alike. */
  readonly rowHeights: readonly number[];
  readonly arePlacesRounded: boolean;
  /**
   * In place of `TALLEST_DRAWN_LIST`. The browser gives a block no height when it is three times as tall.
   * The ends that `tall-list.ts` keeps exact are a sixtieth of this, and no step but a drag may pass one whole, as none can at 6,000,000 px.
   * It is raised where the tallest order would not fit in such an end, which leaves out two kinds of list.
   * An order taller than an end can keep the wheel from the first row, and at 6,000,000 px it would have 3,200 lines.
   * An order taller than the whole list as drawn is drawn wrong, and it would have 190,000 lines.
   * Hardly any table has such orders, so the grid has no rules for them.
   */
  readonly tallestDrawnList: number;
};

const generatedList: fc.Arbitrary<GeneratedList> = fc.record({
  stretches: fc.array(
    fc.record({
      orderCount: fc.oneof(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 20, max: 80 })),
      lineCount: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 23 }), fc.constantFrom(60, 60, 200)),
    }),
    { minLength: 1, maxLength: 4 },
  ),
  areStretchesRepeated: fc.boolean(),
  rowHeights: fc.oneof(
    fc.constantFrom([33], [62]),
    fc.array(
      fc.oneof(
        { weight: 14, arbitrary: fc.constant(31) },
        // A row that wraps, and one that is taller than the window.
        { weight: 6, arbitrary: fc.integer({ min: 20, max: 220 }) },
        { weight: 1, arbitrary: fc.integer({ min: 700, max: 1600 }) },
      ),
      { minLength: 1, maxLength: 97 },
    ),
  ),
  arePlacesRounded: fc.boolean(),
  tallestDrawnList: fc.constantFrom(6_000_000, 150_000, 100_000),
});

type Step =
  /** The scrollbar is dragged to a place between the top, 0, and the end, 1. */
  | { readonly do: "drag"; readonly to: number }
  | { readonly do: "scroll"; readonly by: number }
  | { readonly do: "press"; readonly key: string; readonly hasControl: boolean };

const press = (key: string, hasControl = false) => fc.constant({ do: "press" as const, key, hasControl });
const generatedStep: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({ do: fc.constant("drag" as const), to: fc.double({ min: 0, max: 1, noNaN: true }) }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant("scroll" as const), by: fc.integer({ min: -1250, max: 1250 }) }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant("scroll" as const), by: fc.integer({ min: -180, max: 180 }) }),
  },
  { weight: 5, arbitrary: press("PageDown") },
  { weight: 4, arbitrary: press("PageUp") },
  { weight: 2, arbitrary: press("End", true) },
  { weight: 2, arbitrary: press("Home", true) },
  { weight: 1, arbitrary: press("ArrowDown") },
  { weight: 1, arbitrary: press("ArrowUp") },
);

/** A row of the data, and how far below the top of the first row it starts and ends. */
type Place = { readonly name: string; readonly top: number; readonly bottom: number };

function lineCountsOf({ stretches, areStretchesRepeated }: GeneratedList): readonly number[] {
  const counts = stretches.flatMap(({ orderCount, lineCount }) => Array<number>(orderCount).fill(lineCount));
  return Array.from({ length: ORDER_COUNT }, (_, order) =>
    areStretchesRepeated ? counts[order % counts.length] : (counts[order] ?? counts[counts.length - 1]),
  );
}

function placesOf(lineCounts: readonly number[], rowHeights: readonly number[]): readonly Place[] {
  const places: Place[] = [];
  let top = 0;
  const put = (name: string) => {
    const bottom = top + rowHeights[places.length % rowHeights.length];
    places.push({ name, top, bottom });
    top = bottom;
  };
  lineCounts.forEach((lineCount, order) => {
    put(`${order}`);
    if (lineCount > 0) top += HEADING_HEIGHT;
    for (let line = 0; line < lineCount; line++) put(`${order}/${line}`);
  });
  return places;
}

/** As the row is called in `Place`. */
function nameOf(row: Element): string {
  const orderKey = LevelPath.parent(RowId.levelPath(row.getAttribute("data-row-id") as never))?.parentRowKey;
  const rowKey = row.getAttribute("data-row-key")!;
  return orderKey === undefined ? rowKey : `${orderKey}/${rowKey}`;
}

let framesDue: FrameRequestCallback[];
beforeEach(() => {
  framesDue = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => framesDue.push(callback));
});
afterEach(() => vi.unstubAllGlobals());

/** Runs `body` in a page that shows the list with every order expanded and the cursor on the first one. */
async function visitList(list: GeneratedList, body: (page: PageLayout, places: readonly Place[]) => Promise<void>) {
  const lineCounts = lineCountsOf(list);
  const places = placesOf(lineCounts, list.rowHeights);
  const heights = new Map(places.map(({ name, top, bottom }) => [name, bottom - top]));
  const orderTops = places.filter(({ name }) => !name.includes("/")).map(({ top }) => top);
  const tallestOrder = Math.max(
    ...orderTops.map((top, order) => (orderTops[order + 1] ?? places.at(-1)!.bottom) - top),
  );
  limit.tallestDrawnList = Math.max(list.tallestDrawnList, 60 * tallestOrder);
  const page = layOutPage({
    windowHeight: WINDOW_HEIGHT,
    rowHeightOf: (row) => heights.get(nameOf(row))!,
    tallestBlock: 3 * limit.tallestDrawnList,
  });
  if (list.arePlacesRounded) page.roundPlaces();
  const nodeOf = (levelName: string, rowKey: string) => ({ rowKey, levelName, values: { customer: rowKey } });
  const orders = lineCounts.map((lineCount, order) => ({
    ...nodeOf("orders", `${order}`),
    childLevels: { lines: Array.from({ length: lineCount }, (_, line) => nodeOf("lines", `${line}`)) },
  }));
  const runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource(orders),
    mountedRows: "reported",
    areDetailsExpandedByDefault: true,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(GridRuntimeProvider, { runtime, children: createElement(NuagridRoot) })),
    );
    const cell = container.querySelector<HTMLElement>('[data-grid-part="row"] [data-col-id="customer"]')!;
    const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1 });
    await act(async () => void cell.dispatchEvent(mouseDown));
    cell.focus();
    await body(page, places);
  } finally {
    act(() => root.unmount());
    container.remove();
    page.remove();
    runtime.dispose();
  }
}

const cursorRow = () => document.querySelector('[data-cursor="true"]')!.closest('[data-grid-part="row"]')!;

async function take(step: Step, page: PageLayout): Promise<void> {
  if (step.do === "drag") page.scrollTo(step.to * page.pageHeight());
  else if (step.do === "scroll") page.scrollTo(page.scrollTop() + step.by);
  else {
    const { key, hasControl: ctrlKey } = step;
    const keyDown = new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true });
    await act(async () => void document.activeElement!.dispatchEvent(keyDown));
  }
}

/**
 * What a browser does before it paints: the scroll event, and then the frame that was asked for. Such a frame goes on
 * with what `RowViewport.requestPass` cut off, which it does to end a loop. No list here needs that many renders, so
 * more than one frame means that a new loop is there and hidden by the limit.
 */
function runFrames(page: PageLayout): void {
  page.scrollTo(page.scrollTop());
  const frames = framesDue.splice(0);
  act(() => frames.forEach((frame) => frame(0)));
  page.scrollTo(page.scrollTop());
  expect(framesDue, "frames still due after one").toEqual([]);
}

/** Checks the rows in the window, and returns how far below the top of the window the first row of the list would be. */
function expectViewCovered(places: readonly Place[]): number {
  const isInWindow = ({ top, bottom }: { readonly top: number; readonly bottom: number }) =>
    bottom > TOLERANCE && top < WINDOW_HEIGHT - TOLERANCE;
  const shown = [...document.querySelectorAll('[data-grid-part="row"]')].filter((row) =>
    isInWindow(row.getBoundingClientRect()),
  );
  expect(shown.length, "rows in the window").toBeGreaterThan(0);
  const first = places.find(({ name }) => name === nameOf(shown[0]))!;
  const listTop = shown[0].getBoundingClientRect().top - first.top;
  const due = places.filter(({ top, bottom }) => isInWindow({ top: listTop + top, bottom: listTop + bottom }));
  expect(shown.map(nameOf)).toEqual(due.map(({ name }) => name));
  return listTop;
}

/** The scrollbar leads to both ends of the list, whatever was done before. */
function expectEndsReachable(page: PageLayout, places: readonly Place[]): void {
  const goTo = (top: number) => {
    page.scrollTo(top);
    runFrames(page);
    return expectViewCovered(places);
  };
  expect(goTo(0), "the top of the list").toBe(HEADER_HEIGHT);
  // Where the last orders are taller than was thought, the row in view stays, and the end is a drag further.
  for (let time = 0; time < 3; time++) goTo(page.pageHeight());
  const listBottom = goTo(page.pageHeight()) + places.at(-1)!.bottom;
  expect(Math.abs(listBottom - WINDOW_HEIGHT), "from the end of the list to the end of the window").toBeLessThan(
    TOLERANCE,
  );
}

/** Whole in view under the header or, when it is taller than that, somewhere in view. */
function expectCursorInView(): void {
  const { top, bottom, height } = cursorRow().getBoundingClientRect();
  const isWholeInView = top >= HEADER_HEIGHT - TOLERANCE && bottom <= WINDOW_HEIGHT + TOLERANCE;
  const isTaller = height > WINDOW_HEIGHT - HEADER_HEIGHT;
  const isInView = isTaller ? bottom > HEADER_HEIGHT && top < WINDOW_HEIGHT : isWholeInView;
  expect(isInView, `the cursor, at ${top} to ${bottom}, is in view`).toBe(true);
}

describe("a grid that mounts only the rows in view", () => {
  it("shows every row that belongs in the window, and the cursor after a key, whatever the list and the steps", async () => {
    await fc.assert(
      fc.asyncProperty(generatedList, fc.array(generatedStep, { minLength: 1, maxLength: 25 }), async (list, steps) => {
        await visitList(list, async (page, places) => {
          runFrames(page);
          let listTop = expectViewCovered(places);
          for (const step of steps) {
            const cursorBefore = nameOf(cursorRow());
            const listTopBefore = listTop;
            const roomToScroll = page.pageHeight() - WINDOW_HEIGHT;
            const scrollTopDue = page.scrollTop() + (step.do === "scroll" ? step.by : 0);
            await take(step, page);
            runFrames(page);
            listTop = expectViewCovered(places);
            // Less than one pixel of the scrollbar stands for, so it is no drag of it. No end of the page stops it, nor one
            // of the list, which can be nearer than the page says until the rows on the way are measured.
            const isSmallScroll = step.do === "scroll" && Math.abs(step.by) < page.pageHeight() / WINDOW_HEIGHT;
            const listTopDue = listTopBefore - (step.do === "scroll" ? step.by : 0);
            const isInList = listTopDue <= HEADER_HEIGHT && listTopDue + places.at(-1)!.bottom >= WINDOW_HEIGHT;
            if (isSmallScroll && isInList && scrollTopDue > 0 && scrollTopDue < roomToScroll) {
              expect(Math.abs(listTopBefore - step.by - listTop), "from where the wheel leads").toBeLessThan(TOLERANCE);
            }
            // A key that leads nowhere, as Page Down on the last row, leaves the page where the user scrolled it.
            if (step.do === "press" && nameOf(cursorRow()) !== cursorBefore) expectCursorInView();
          }
          expectEndsReachable(page, places);
        });
      }),
      { numRuns: 150 },
    );
  }, 600_000);
});
