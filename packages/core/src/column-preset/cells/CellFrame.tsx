import type { ReactNode } from "react";
import type { CellRenderProps } from "../../react/schema";
import { ownPointerInputAttributes } from "../../react/internal/dom-targets";

export function CellFrame({
  children,
  renderAction,
  ...props
}: {
  children: ReactNode;
  renderAction?: (props: CellRenderProps) => ReactNode;
} & CellRenderProps) {
  return (
    <span data-grid-part="cell-frame" data-with-action={String(renderAction != null)}>
      <span data-grid-part="cell-frame-content">{children}</span>
      {renderAction ? (
        <span data-grid-part="cell-frame-actions" {...ownPointerInputAttributes()}>
          <span data-grid-part="cell-frame-action-inner">{renderAction(props)}</span>
        </span>
      ) : null}
    </span>
  );
}
