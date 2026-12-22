// Buttons (spec §2.4): capsules with no gradient, border or shadow. Primary is ink, the one per
// screen; secondary is the soft fill; danger is red text on the fill; danger-filled, white on red,
// only confirms a delete (§8). Heights: workout 56, regular (phone) 52, small (toolbar) 36.
import type { ButtonHTMLAttributes, Ref } from "react";

import { Icon, type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "danger" | "danger-filled";
export type ButtonSize = "workout" | "regular" | "small";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  /** Keeps its width and name, shows a spinner and ignores clicks, but stays focusable. */
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** The class list for a button-styled element, so links can look like buttons. */
export function buttonClass(
  variant: ButtonVariant = "secondary",
  size: ButtonSize = "regular",
  block = false,
): string {
  return ["button", `button--${variant}`, `button--${size}`, block ? "button--block" : ""]
    .filter(Boolean)
    .join(" ");
}

export function Button({
  variant = "secondary",
  size = "regular",
  block = false,
  busy = false,
  type = "button",
  className,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={[buttonClass(variant, size, block), className].filter(Boolean).join(" ")}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={busy ? (event) => event.preventDefault() : onClick}
      {...rest}
    >
      {busy ? (
        <>
          {/* The label stays (transparent) so the width and the name do not change. */}
          <span className="button__label">{children}</span>
          <span className="button__spinner" aria-hidden="true" />
        </>
      ) : (
        children
      )}
    </button>
  );
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  /** The button's name; the icon itself is hidden. */
  label: string;
  /** Regular is 44 drawn; small is 36 drawn with a 44 px target. */
  size?: "regular" | "small";
  ref?: Ref<HTMLButtonElement>;
}

/** A round button showing only an icon (back, close, the toolbar's settings). */
export function IconButton({
  icon,
  label,
  size = "regular",
  type = "button",
  className,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      className={["icon-button", `icon-button--${size}`, className].filter(Boolean).join(" ")}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}
