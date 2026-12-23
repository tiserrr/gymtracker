// What every modal layer does (dialogs, sheets, the sign-out question): focus moves into it when
// it opens, Tab stays inside it, Escape closes it, and focus goes back to where it was on close.
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * `layer` is the modal's outermost element. Focus starts on `initial` when given, otherwise on
 * the first thing that can take it.
 */
export function useModal(
  layer: RefObject<HTMLElement | null>,
  onClose: () => void,
  initial?: RefObject<HTMLElement | null>,
) {
  // The latest onClose, without re-running the effect (which would move focus) when it changes.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  // A layout effect: focus is inside before the modal is seen. A plain effect can run later, so a
  // key pressed at once would still go to the screen behind.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    (initial?.current ?? layer.current?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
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
      const active = document.activeElement;
      const inside = layer.current.contains(active);
      // A heading given the focus first sits before everything Tab can reach.
      const ahead = !!active && !!(active.compareDocumentPosition(first) & 4);
      if (event.shiftKey && (active === first || !inside || ahead)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
    // Runs once per opening: the layer and the first focus are fixed for a modal's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
