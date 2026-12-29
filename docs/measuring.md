# See for yourself how fast the grid is

This page is for anyone who wants a feel for what the grid can take: you,
sitting at your own machine, first of all, and coding agents too. Nothing here
needs a special browser or any setup beyond `pnpm install`. Run every command
from the repository root. None of them changes a source file.

| You want to                                          | Run                                      | Takes                 |
| ---------------------------------------------------- | ---------------------------------------- | --------------------- |
| Scroll and press keys in a big grid, and see timings | `pnpm example:scale`                     | a few seconds to open |
| See what a scroll costs in the core, without a page  | `BENCH_ONLY="A scroll" pnpm bench`       | seconds               |
| Try the grid's features on a few rows                | `pnpm dev`                               | a few seconds to open |
| See the core at a million rows, with memory          | `pnpm bench:shapes`                      | under a minute        |
| See the same for a shape of your own                 | `pnpm bench:shapes 100000 9 0 8`         | seconds               |
| Find which functions the time goes to                | `pnpm bench:shapes:profile 100000 9 0 8` | seconds               |
| See updates, inserts and pastes in a million rows    | `pnpm bench:rows`                        | seconds               |
| See sorting and filtering, up to a million rows      | `pnpm bench:arrange`                     | under a minute        |
| Compare many small core operations                   | `pnpm bench`                             | a minute or so        |

## The scale page: the grid in your browser

`pnpm example:scale` builds everything and opens the page in your usual browser
(or open <http://localhost:4173/scale.html> yourself). Ctrl-C stops it.

A grid is created in one of two ways, and the page can measure both:

- **Every row mounted** (`mountedRows: "all"`, the default). Every row has its
  elements on the page, so the time to appear and the memory grow with the
  number of rows. About 4,000 rows of 8 columns is comfortable.
- **The rows in view mounted** (`mountedRows: "reported"`). Only the rows that
  you can see and a few on each side have elements, so a scroll costs about the
  same at 1,000 rows and at 1,000,000. The time to appear still grows with the
  number of rows, because the grid reads through them once, and stays well under
  a second at 1,000,000.

1. Click a preset. The first group mounts every row, and the second the rows in
   view, in a box 800 px high. The grid appears, and the panel on the right
   fills with timings as the page presses keys, writes cells and scrolls. Wait
   for "Finished yes". If it says "no" instead, the grid threw an error or went
   from the page. The panel then gives the reason and shows no figures.
2. Press **Time the scrolls** to see what a scroll costs. The next section says
   how to read the table.
3. Now use the grid yourself: click a cell, hold an arrow key, scroll, expand
   and collapse an order. Judge by feel, not only by the figures.
4. Type larger sizes and press **Run** until it feels slow. Raise the sizes in
   steps while **mount** says "every row", because tens of thousands of mounted
   rows can freeze the tab for a long time and take gigabytes. With "the rows in
   view" the limit is the memory for the rows themselves.
5. Run a size of up to about 4,000 rows with both choices of **mount**. The
   difference is what the rows out of view cost.
6. Change **draw with** and run the same size again, with every row mounted. "A
   plain table" is about the least the browser can be asked to do. "The grid's
   HTML and CSS alone" is the grid's markup without React. The differences
   between the three are what our markup costs, and what React and the core
   cost.

"17 ms, worst 105 ms" is the median and the slowest of a few tries, each from
the key press, write or scroll to the paint that shows it. That includes the
wait for the next frame, so on a screen of 60 frames a second it is seldom under
16 ms. A size is comfortable when it is on screen within a second, the medians
are under 100 ms and nothing takes over 200 ms. The presets that mount every row
are about four fifths of the largest sizes that passed on an M1 Max.

For memory, **Measure page memory** asks the browser (Chrome only, and it can
take a minute), but leaves out much of what layout uses. For the whole tab, look
at Chrome's own Task Manager, in its Window menu or under More tools.

### What one step of a scroll costs

**Time the scrolls** runs four scrolls, each from the top of the list:

| Scroll              | Steps                                    | What it shows                                                     |
| ------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| Wheel               | 40 of 100 px                             | Everyday scrolling. Some steps mount no row, so look at the worst |
| Fling               | 40 of 1,500 px                           | Each step replaces every row in view, so look at the median       |
| Scrollbar           | 40 jumps, evenly from the top to the end | Whether a place far away costs more than one nearby               |
| One jump to the end | 1                                        | The same for the longest way                                      |

- A time is the work of one step: the scroll event, what React renders in it,
  and the browser's layout. The wait for the frame and the painting are not in
  it, so it can be compared with the 16.7 ms that a frame has on a screen of 60
  frames a second.
- **Late frames** counts the steps after which the next frame came late, which a
  user can see as a stutter. Painting is in this count.
- **Rows mounted, at most** counts the rows of every level that were on the page
  after a step. In a view of 800 px with no order expanded it is under 50,
  however long the list is. The row with the cursor is one of them.
- A short list comes to its end early, and the table then says how many steps
  moved it.
- With **lines come** "from a slow server", as in the preset **Slow server**,
  the table also says how long after the last step the lines in view were there.
  It says nothing where they had come before, as when you time the scrolls
  again. That server takes 300 ms for a request and answers six at a time.

With every row mounted, a step costs next to nothing, because the rows are on
the page already. Frames can still be late, because painting so many rows takes
time of its own. The price is the time to appear and the memory.

### The address of a run

Each run is a page load, and its address has everything that was chosen, so you
can keep an address or send it to someone:

| Field         | Values                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `orders`      | From 1. With `columns` it is needed for a run                                                               |
| `lines`       | Under each order. 0 when left out                                                                           |
| `lots`        | Under each line. 0 when left out                                                                            |
| `columns`     | Of every level, from 2                                                                                      |
| `drawer`      | `grid` when left out, or `gridHtml` or `table`                                                              |
| `mountedRows` | `all` when left out, or `reported`                                                                          |
| `scroll`      | `page` when left out, or `box` for a box 800 px high. The window must be that high too, or it cuts the view |
| `details`     | `expanded` when left out, or `collapsed`                                                                    |
| `server`      | `memory` when left out, or `slow`                                                                           |

### Keep the page in sight

Take browser timings in a window that you can see, or in headless Google Chrome
when a script runs the page. Browsers slow down a page that is hidden, such as a
tab in the background or a browser pane that is not on screen: they give it few
frames or none. The figures are then wrong, or the run never ends.

## The shapes bench: the core alone, in Node

The four numbers are orders, lines under each order, lots under each line, and
columns, so `100000 9 0 8` is a million rows in two levels. Without numbers it
runs five shapes in a row. Then the process's memory includes what the earlier
shapes left behind, so ask for one shape to see its own.

`pnpm bench:shapes:profile` takes the same numbers and writes a `.cpuprofile`
file to `packages/core/node_modules/.profiles`. To read it, open Chrome's
DevTools, then the Performance panel, and load the file.

## So that figures mean something

- Close other heavy programs, and run one measurement at a time.
- Run it two or three times. Differences of a tenth are noise.
- Compare only figures from the same machine.
- Measure React in the scale page, not in `pnpm dev`, where React is several
  times slower.
