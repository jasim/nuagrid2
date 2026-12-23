import { Check, X } from "lucide-react";
import parts from "../parts.module.css";

export function BooleanIcon({ value }: { value: boolean }) {
  const Icon = value ? Check : X;
  return (
    <span className={parts.booleanCell}>
      <Icon aria-label={String(value)} className={parts.booleanIcon} data-value={String(value)} />
    </span>
  );
}
