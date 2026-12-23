// A modal layer over the screen (spec §2.4, §8): under 900 px a sheet from the bottom, from 900 px
// a centred 480 px dialog. Focus, Tab, Escape and the focus going back are in `useModal`.
import { type ReactNode, type RefObject, useRef } from "react";

import { useMediaQuery } from "../lib/useMediaQuery";
import { useModal } from "./useModal";

export const WIDE = "(min-width: 900px)";

export type ModalKind = "sheet" | "dialog" | "side";

interface DialogProps {
  /** id of the element that names the dialog (usually its heading). */
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
  /** "alertdialog" for a question that needs an answer. */
  role?: "dialog" | "alertdialog";
  /** Fill the phone's screen (an editor) instead of sitting at the bottom. */
  full?: boolean;
  /** How it sits; by default a sheet on the phone and a dialog on the desktop. */
  kind?: ModalKind;
  className?: string;
  /** Where the focus starts, when not on the first control. */
  initial?: RefObject<HTMLElement | null>;
}

export function Dialog({
  labelledBy,
  onClose,
  children,
  role = "dialog",
  full = false,
  kind,
  className,
  initial,
}: DialogProps) {
  const layer = useRef<HTMLDivElement>(null);
  const wide = useMediaQuery(WIDE);
  useModal(layer, onClose, initial);

  return (
    <div
      ref={layer}
      className={[
        "modal",
        `modal--${kind ?? (wide ? "dialog" : "sheet")}`,
        full ? "modal--full" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      role={role}
      aria-modal="true"
      aria-labelledby={labelledBy}
    >
      <div className="modal__panel">{children}</div>
    </div>
  );
}
