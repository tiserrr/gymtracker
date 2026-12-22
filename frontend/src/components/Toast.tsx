// A short note at the bottom of the screen, often with Undo (spec §2.4). It leaves after 6 seconds,
// but not while it has the focus or the pointer is over it; after that it gets 6 seconds again.
import { useEffect, useRef, useState } from "react";

const SHOWN_MS = 6000;

interface ToastProps {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Called once the toast should leave: after its time, or after its action. */
  onGone: () => void;
}

export function Toast({ message, actionLabel, onAction, onGone }: ToastProps) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const gone = useRef(onGone);
  useEffect(() => {
    gone.current = onGone;
  }, [onGone]);

  useEffect(() => {
    if (focused || hovered) return;
    const timer = setTimeout(() => gone.current(), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [focused, hovered]);

  return (
    <div
      role="status"
      className="toast"
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <p className="toast__message">{message}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            onAction();
            onGone();
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
