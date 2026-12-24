# See for yourself how fast the grid is

This page is for anyone who wants a feel for what the grid can take: you,
sitting at your own machine, first of all, and coding agents too. Nothing here
needs a special browser or any setup beyond `pnpm install`. Run every command
from the repository root. None of them changes a source file.

| You want to                                          | Run                                      | Takes                 |
| ---------------------------------------------------- | ---------------------------------------- | --------------------- |
| Scroll and press keys in a big grid, and see timings | `pnpm example:scale`                     | a few seconds to open |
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

1. Click **Flat**, **Wide**, **Nested** or **Three levels**. The grid is drawn,
   and the panel on the right fills with timings as the page presses keys,
   writes cells and scrolls. Wait for "Finished".
2. Now use it yourself: click a cell, hold an arrow key, scroll, fold an order.
   Judge by feel, not only by the figures.
3. Type larger sizes and press **Run** until it feels slow. Every row is really
   drawn, as there is no virtualization yet, so raise sizes in steps: tens of
   thousands of rows can freeze the tab for a long time and take gigabytes.
4. Change **draw with** and run the same size again. "A plain table" is about
   the least the browser can be asked to do. "The grid's HTML and CSS alone" is
   the grid's markup without React. The differences between the three are what
   our markup costs, and what React and the core cost.

"17 ms, worst 105 ms" is the median and the slowest of a few tries, each from
the key press, write or scroll to the paint that shows it. A size is comfortable
when it is on screen within a second, the medians are under 100 ms and nothing
takes over 200 ms. The presets are about four fifths of the largest sizes that
passed on an M1 Max.

For memory, **Measure page memory** asks the browser (Chrome only, and it can
take a minute), but leaves out much of what layout uses. For the whole tab, look
at Chrome's own Task Manager, in its Window menu or under More tools.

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
