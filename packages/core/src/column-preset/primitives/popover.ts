import { cn } from "../../react/internal/class-names";
import styles from "./primitives.module.css";

export { Popover } from "@base-ui/react/popover";

/** Class names for the popover of a column's menu. */
export const columnMenuClassNames = {
  positioner: cn(styles.positioner, styles.columnMenuPositioner),
  popup: cn(styles.floatingSurface, styles.animatedPopup, styles.columnMenuPopup),
  title: styles.columnMenuTitle,
  button: cn(styles.menuItem, styles.menuButton),
} as const;
