import type { ReactNode } from "react";
import type { CellRenderProps } from "../../react/schema";
import { ownPointerInputAttrs } from "../../react/internal/dom-targets";

export function CellFrame({
  children,
  action,
  ...props
}: {
  children: ReactNode;
  action?: (props: CellRenderProps) => ReactNode;
} & CellRenderProps) {
  return (
    <span data-grid-part="cell-frame" data-with-action={String(action != null)}>
      <span data-grid-part="cell-frame-content">{children}</span>
      {action ? (
        <span data-grid-part="cell-frame-actions" {...ownPointerInputAttrs()}>
          <span data-grid-part="cell-frame-action-inner">{action(props)}</span>
        </span>
      ) : null}
    </span>
  );
}
