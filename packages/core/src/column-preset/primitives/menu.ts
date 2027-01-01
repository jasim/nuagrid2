import { cn } from "../../react/internal/class-names";
import styles from "./primitives.module.css";

export { Menu } from "@base-ui/react/menu";

/** Class names for a menu that opens at the pointer. */
export const menuClassNames = {
  positioner: styles.positioner,
  popup: cn(styles.floatingSurface, styles.animatedPopup, styles.menuPopup),
  item: styles.menuItem,
  linkItem: cn(styles.menuItem, styles.menuLinkItem),
  separator: styles.menuSeparator,
} as const;
