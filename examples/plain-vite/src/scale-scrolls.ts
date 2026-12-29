// What one step of a scroll costs on the scale page: the scroll event, what the grid renders in it, and
// the browser's layout, all in one frame. The wait for that frame, and the painting after it, are not in
// the time. A frame has 16.7 ms on a screen of 60 frames a second, and a step that takes longer shows
// as a late frame.

type Scroll = {
  readonly name: string;
  readonly stepCount: number;
  /** Where the step of `index` scrolls to, in px from the top. It is asked for at each step, because the list's height can change on the way. */
  readonly getScrollTop: (scrolled: Element, index: number) => number;
};

const scrollEndOf = ({ scrollHeight, clientHeight }: Element) => scrollHeight - clientHeight;

/** Each starts at the top. */
const SCROLLS: readonly Scroll[] = [
  { name: "Wheel, 100 px", stepCount: 40, getScrollTop: ({ scrollTop }) => scrollTop + 100 },
  // A step replaces every row in view.
  { name: "Fling, 1,500 px", stepCount: 40, getScrollTop: ({ scrollTop }) => scrollTop + 1_500 },
  {
    name: "Scrollbar, top to end",
    stepCount: 40,
    getScrollTop: (scrolled, index) => (scrollEndOf(scrolled) * (index + 1)) / 40,
  },
  { name: "One jump to the end", stepCount: 1, getScrollTop: scrollEndOf },
];

/** In ms. */
export type ScrollFigure = {
  readonly name: string;
  /** One for each step that moved the list. A short list comes to its end before the last step. */
  readonly times: readonly number[];
  /** Steps after which the next frame came late. */
  readonly lateFrameCount: number;
  readonly mostMountedRows: number;
  /** From the last step until every level in view had its rows, or null when none was loading. */
  readonly untilLinesCame: number | null;
};

/** Runs each scroll once, one after another. `box` holds the rows, and `scrolled` is what scrolls them. */
export async function timeScrolls(box: Element, scrolled: Element): Promise<readonly ScrollFigure[]> {
  const frameLength = await measureFrameLength();
  const figures: ScrollFigure[] = [];
  for (const scroll of SCROLLS) {
    scrollAtOnce(scrolled, 0);
    for (let count = 0; count < 5; count++) await nextPaint();
    figures.push(await timeScroll(scroll, box, scrolled, frameLength));
  }
  scrollAtOnce(scrolled, 0);
  return figures;
}

async function timeScroll(
  { name, stepCount, getScrollTop }: Scroll,
  box: Element,
  scrolled: Element,
  frameLength: number,
): Promise<ScrollFigure> {
  const times: number[] = [];
  const frameStarts: number[] = [];
  let mostMountedRows = 0;
  for (let index = 0; index < stepCount; index++) {
    const { taken, frameStart } = await timeScrollStep(scrolled, getScrollTop(scrolled, index));
    if (taken !== null) times.push(taken);
    frameStarts.push(frameStart);
    mostMountedRows = Math.max(mostMountedRows, countMountedRows(box));
  }
  const ended = performance.now();
  frameStarts.push(await nextFrameStart());
  const lateFrameCount = lengthsBetween(frameStarts).filter((length) => length > 1.5 * frameLength).length;

  let untilLinesCame: number | null = null;
  while (isLevelLoadingInView(box)) untilLinesCame = (await nextPaint()) - ended;
  return { name, times, lateFrameCount, mostMountedRows, untilLinesCame };
}

/**
 * Scrolls to `scrollTop` between two frames, as the browser does for a user. The next frame starts with the
 * scroll event, and its animation callbacks run after that. Resolves once the frame is painted. `taken` is
 * null when the list did not move, because it was at its end.
 */
function timeScrollStep(
  scrolled: Element,
  scrollTop: number,
): Promise<{ readonly taken: number | null; readonly frameStart: number }> {
  return new Promise((resolve) => {
    let began: number | null = null;
    // The window is told of a scroll before the document, where the grid listens.
    const listening = new AbortController();
    window.addEventListener("scroll", () => (began ??= performance.now()), {
      capture: true,
      signal: listening.signal,
    });
    scrollAtOnce(scrolled, scrollTop);
    requestAnimationFrame((frameStart) => {
      listening.abort();
      scrolled.getBoundingClientRect(); // Has the browser lay out what the scroll event changed.
      const taken = began === null ? null : performance.now() - began;
      afterPaint(() => resolve({ taken, frameStart }));
    });
  });
}

const scrollAtOnce = (scrolled: Element, top: number): void => scrolled.scrollTo({ top, behavior: "instant" });

/** How long this screen shows a frame: the median of 20 frames in which nothing happens. */
async function measureFrameLength(): Promise<number> {
  const frameStarts: number[] = [];
  for (let count = 0; count <= 20; count++) frameStarts.push(await nextFrameStart());
  return lengthsBetween(frameStarts).sort((a, b) => a - b)[10];
}

const lengthsBetween = (frameStarts: readonly number[]): number[] =>
  frameStarts.slice(1).map((frameStart, index) => frameStart - frameStarts[index]);

const nextFrameStart = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));

/** When the next frame is laid out and painted. */
export function nextPaint(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(() => afterPaint(() => resolve(performance.now()))));
}

/** Calls `onPainted` after the frame whose animation callback this is called in: a message sent from there arrives after layout and paint. */
function afterPaint(onPainted: () => void): void {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    onPainted();
  };
  port2.postMessage(null);
}

/** The rows of every level that are on the page, drawn by the grid or as a baseline. */
export const countMountedRows = (box: Element): number =>
  box.querySelectorAll("[data-grid-part=row], [data-baseline=row]").length;

/** The part of the window in which `box` shows its rows. */
export function viewOf(box: Element): { readonly top: number; readonly bottom: number } {
  const { top, bottom } = box.getBoundingClientRect();
  return { top: Math.max(0, top), bottom: Math.min(window.innerHeight, bottom) };
}

function isLevelLoadingInView(box: Element): boolean {
  const view = viewOf(box);
  return [...box.querySelectorAll("[aria-busy=true]")].some((level) => {
    const { top, bottom } = level.getBoundingClientRect();
    return bottom > view.top && top < view.bottom;
  });
}
