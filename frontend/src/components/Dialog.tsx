// A modal layer over the screen: a sheet on a dimmed background. Focus moves into it when it
// opens, Tab stays inside it, Escape closes it, and focus goes back to where it was on close.
import { type ReactNode, useEffect, useRef } from "react";

import { Sheet } from "./Sheet";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  /** id of the element that names the dialog (usually its heading). */
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
  /** "alertdialog" for a question that needs an answer. */
  role?: "dialog" | "alertdialog";
  /** Fill the screen (a phone editor) instead of sitting at the bottom. */
  full?: boolean;
  className?: string;
}

export function Dialog({
  labelledBy,
  onClose,
  children,
  role = "dialog",
  full = false,
  className,
}: DialogProps) {
  const layer = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    layer.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close.current();
        return;
      }
      if (event.key !== "Tab" || !layer.current) return;
      const items = [...layer.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, []);

  return (
    <div
      ref={layer}
      className={["confirm-layer", full ? "confirm-layer--full" : "", className]
        .filter(Boolean)
        .join(" ")}
      role={role}
      aria-modal="true"
      aria-labelledby={labelledBy}
    >
      <Sheet as="div" className="confirm-layer__sheet">
        {children}
      </Sheet>
    </div>
  );
}
