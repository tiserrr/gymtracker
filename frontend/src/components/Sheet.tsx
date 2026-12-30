// A sheet (spec §2.4): on the phone it rises from the bottom with a grabber and a Close button,
// and closes on Escape, on Close or when the grabber is dragged down 120 px. From 900 px it is a
// centred 480 px dialog, or with `side` a 480 px panel on the right (All sets). A sheet that
// creates or deletes something has "Cancel" at the start instead (create-exercise-phone,
// delete-account-phone); Delete my account shows its title large, above its content.
import { type PointerEvent, type ReactNode, type RefObject, useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import { useMediaQuery } from "../lib/useMediaQuery";
import { Dialog, WIDE } from "./Dialog";

/** How far down the grabber must be dragged to close the sheet. */
const CLOSE_DRAG_PX = 120;

interface SheetProps {
  title: string;
  onClose: () => void;
  side?: boolean;
  /** "Cancel" (or "Back", to the step before) at the start of the bar instead of "Close" at its end. */
  cancel?: boolean | "back";
  /** The title as Title 1 above the content instead of in the bar. */
  largeTitle?: boolean;
  /** No button in the bar: the content holds every way out (Escape and the grabber still close). */
  bare?: boolean;
  /** Fill the phone's screen, as an editor does. */
  full?: boolean;
  /** "alertdialog" for a question that needs an answer. */
  role?: "dialog" | "alertdialog";
  /** Where the focus starts, when not on the first control. */
  initial?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

export function Sheet({
  title,
  onClose,
  side = false,
  cancel = false,
  largeTitle = false,
  bare = false,
  full = false,
  role,
  initial,
  children,
}: SheetProps) {
  const { t } = useTranslation();
  const id = useId();
  const wide = useMediaQuery(WIDE);

  return (
    <Dialog
      labelledBy={`${id}-title`}
      onClose={onClose}
      kind={wide ? (side ? "side" : "dialog") : "sheet"}
      full={full}
      role={role}
      initial={initial}
    >
      {!wide && <Grabber onClose={onClose} />}
      <div className="modal__head">
        {cancel && (
          <button type="button" className="modal__close modal__close--start" onClick={onClose}>
            {t(cancel === "back" ? "controls.back" : "controls.cancel")}
          </button>
        )}
        {!largeTitle && (
          <h2 id={`${id}-title`} className="modal__title">
            {title}
          </h2>
        )}
        {!cancel && !bare && (
          <button type="button" className="modal__close" onClick={onClose}>
            {t("controls.close")}
          </button>
        )}
      </div>
      <div className="modal__body">
        {largeTitle && (
          <h2 id={`${id}-title`} className="modal__large-title t-1">
            {title}
          </h2>
        )}
        {children}
      </div>
    </Dialog>
  );
}

/** The handle at the top of a phone sheet: dragging it moves the sheet down, far enough closes. */
function Grabber({ onClose }: { onClose: () => void }) {
  const start = useRef<number | null>(null);

  const panel = (event: PointerEvent) =>
    (event.currentTarget as HTMLElement).closest<HTMLElement>(".modal__panel")!;
  const distance = (event: PointerEvent) => Math.max(0, event.clientY - start.current!);
  const reset = (event: PointerEvent) => {
    start.current = null;
    panel(event).style.transform = "";
    panel(event).style.transition = "";
  };

  return (
    <div
      className="modal__grabber"
      aria-hidden="true"
      onPointerDown={(event) => {
        start.current = event.clientY;
        // Keep receiving the moves when the finger leaves the small handle.
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // No such pointer (a synthetic event): the moves still arrive while over the handle.
        }
        panel(event).style.transition = "none";
      }}
      onPointerMove={(event) => {
        if (start.current === null) return;
        panel(event).style.transform = `translateY(${distance(event)}px)`;
      }}
      onPointerUp={(event) => {
        if (start.current === null) return;
        const far = distance(event) >= CLOSE_DRAG_PX;
        reset(event);
        if (far) onClose();
      }}
      onPointerCancel={reset}
    />
  );
}
