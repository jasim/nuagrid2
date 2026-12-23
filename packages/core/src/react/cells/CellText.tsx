import { isValidElement, type ReactNode } from "react";

/**
 * The typeface of a cell's text: `text` for words, `data` for dates and ids,
 * `number` for amounts, which are also a little bolder.
 */
export type CellTextFont = "text" | "data" | "number";

/**
 * How a cell's text is colored, and weighted in the `number` font.
 * `placeholder` is for text that stands in for a value, `empty` for null and
 * zero, `strong` for a column that emphasizes every value, and `positive` and
 * `negative` for a value the column's color rule marks.
 */
export type CellTextTone = "plain" | "muted" | "link" | "placeholder" | "empty" | "strong" | "positive" | "negative";

export type CellTextProps = {
  readonly text: string;
  readonly font?: CellTextFont;
  readonly tone?: CellTextTone;
};

/**
 * What a column returns for a cell that shows only text. `GridCell` does not
 * render it: it draws the text in the cell's own element, in this font and tone
 * (`cellTextOf`). Inside an element of a host's it renders as a `span` that
 * looks the same, so a host can wrap a column's `defaultContent`.
 */
export function CellText(props: CellTextProps) {
  return (
    <span data-grid-part="text-cell" {...cellTextAttributes(props)}>
      {props.text}
    </span>
  );
}

/**
 * The attributes that CSS draws text by. An element with `data-font` holds text
 * and no other element, so that the text can end in an ellipsis.
 */
export function cellTextAttributes({ font = "text", tone }: Omit<CellTextProps, "text">): {
  "data-font": CellTextFont;
  "data-tone": CellTextTone | undefined;
} {
  return { "data-font": font, "data-tone": tone };
}

/**
 * The text of a cell whose column returned nothing else: a `CellText`, a string
 * or a number, or nothing at all, which is empty text. Undefined for any other
 * element, which is the column's to style.
 */
export function cellTextOf(content: ReactNode): CellTextProps | undefined {
  if (content === null || content === undefined || typeof content === "boolean") return { text: "" };
  if (typeof content === "string" || typeof content === "number") return { text: String(content) };
  if (isValidElement<CellTextProps>(content) && content.type === CellText) return content.props;
  return undefined;
}
