import type { ElementType, ReactNode } from "react";

interface SheetProps {
  children: ReactNode;
  as?: ElementType;
  className?: string;
}

/** The near-white sheet that slides up over the coloured field, with the details below it. */
export function Sheet({ children, as: Tag = "section", className }: SheetProps) {
  return <Tag className={["sheet", className].filter(Boolean).join(" ")}>{children}</Tag>;
}
