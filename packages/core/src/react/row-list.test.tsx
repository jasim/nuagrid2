// @vitest-environment happy-dom
// A list that a user picks whole rows from, with the mouse and the keyboard, through the real grid.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGridRuntime,
  createInMemoryDataSource,
  GridRuntimeProvider,
  NuagridRoot,
  rowCheckboxes,
  number,
  text,
  topics,
  type GridSchema,
  type ReactGridRuntime,
} from "./index";
import { rowKeyOf } from "../index";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: GridSchema = {
  rootLevelName: "drafts",
  levels: {
    drafts: {
      name: "drafts",
      rowSelector: rowCheckboxes,
      childLevels: [],
      options: {},
      columns: [text({ id: "payee", name: "Payee", edit: "default" }), number({ id: "amount", name: "Amount" })],
    },
  },
};
const draft = (rowKey: string) => ({
  rowKey,
  levelName: "drafts",
  values: { payee: `payee ${rowKey}`, amount: Number(rowKey) * 10 },
});

let container: HTMLDivElement;
let root: Root;
let runtime: ReactGridRuntime;

beforeEach(async () => {
  runtime = createGridRuntime({
    schema,
    dataSource: createInMemoryDataSource(["1", "2", "3", "4"].map(draft)),
    interactionMode: "row",
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <GridRuntimeProvider runtime={runtime}>
        <NuagridRoot />
      </GridRuntimeProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  runtime.dispose();
  vi.restoreAllMocks();
});

const row = (rowKey: string) => container.querySelector<HTMLElement>(`[data-row-key="${rowKey}"]`)!;
const cell = (rowKey: string) => row(rowKey).querySelector<HTMLElement>('[data-col-id="amount"]')!;
const checkbox = (rowKey: string) => row(rowKey).querySelector<HTMLElement>('[role="checkbox"]')!;
/** What a host's panel beside the list would show. */
const selected = () => runtime.read(topics.selectedRows()).map(rowKeyOf);
const press = (element: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1, ...init });
  act(() => void element.dispatchEvent(event));
  return event;
};
const pressKey = (key: string, init: KeyboardEventInit = {}) =>
  act(
    () =>
      void document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
      ),
  );
const openMenuOn = (element: Element) =>
  act(async () => void element.dispatchEvent(new PointerEvent("contextmenu", { bubbles: true, cancelable: true })));
const copy = async (startCopy: () => unknown) => {
  const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  await act(async () => void startCopy());
  return (await write.mock.calls[0][0][0].getType("text/plain")).text();
};

describe("a list of whole rows", () => {
  it("selects the row under a press and gives it the focus, and the arrows go on from there", () => {
    press(cell("2"));
    expect(selected()).toEqual(["2"]);
    expect(document.activeElement).toBe(row("2"));
    pressKey("ArrowDown");
    expect(selected()).toEqual(["3"]);
    expect(document.activeElement).toBe(row("3"));
    pressKey("ArrowDown", { shiftKey: true });
    expect(selected()).toEqual(["3", "4"]);
  });

  it("selects a run with Shift and a press, which marks no text, and one more row with Cmd or a checkbox", () => {
    press(cell("1"));
    expect(press(cell("2"), { shiftKey: true }).defaultPrevented).toBe(true);
    expect(selected()).toEqual(["1", "2"]);
    press(cell("4"), { metaKey: true });
    expect(selected()).toEqual(["1", "2", "4"]);
    press(checkbox("1"));
    expect(selected()).toEqual(["2", "4"]);
    expect(document.activeElement).toBe(row("1"));
  });

  it("opens no editor at a double press", () => {
    const payee = row("2").querySelector('[data-col-id="payee"]')!;
    press(payee);
    press(payee, { detail: 2 });
    expect(container.querySelector('[data-grid-part="editor-overlay"]')).toBeNull();
    expect(selected()).toEqual(["2"]);
  });

  it("copies the selected rows, in listed order and with every column", async () => {
    press(cell("3"));
    press(cell("1"), { metaKey: true });
    const copied = await copy(() => {
      const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
      document.activeElement!.dispatchEvent(event);
    });
    expect(copied).toBe("payee 1\t10\npayee 3\t30\n");
  });

  it("keeps the selection at a right click on a selected row, and else selects the row, so Copy takes what is marked", async () => {
    press(cell("1"));
    press(cell("2"), { shiftKey: true });
    await openMenuOn(cell("1"));
    expect(selected()).toEqual(["1", "2"]);
    await openMenuOn(cell("4"));
    expect(selected()).toEqual(["4"]);
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      ({ textContent }) => textContent === "Copy with headers",
    )!;
    expect(await copy(() => item.click())).toBe("Payee\tAmount\npayee 4\t40\n");
  });
});
