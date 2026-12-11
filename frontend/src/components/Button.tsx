import type { ButtonHTMLAttributes, Ref } from "react";

export type ButtonVariant = "main" | "secondary" | "quiet";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** `main` is the one sand button on a screen; `secondary` is soft grey; `quiet` is a text link. */
  variant?: ButtonVariant;
  block?: boolean;
  /** Shows the label as busy and ignores clicks, but stays focusable and announced. */
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** The class list for a button-styled element, so links can look like buttons. */
export function buttonClass(variant: ButtonVariant = "secondary", block = false): string {
  return ["button", `button--${variant}`, block ? "button--block" : ""].filter(Boolean).join(" ");
}

export function Button({
  variant = "secondary",
  block = false,
  busy = false,
  type = "button",
  className,
  onClick,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={[buttonClass(variant, block), className].filter(Boolean).join(" ")}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={busy ? (event) => event.preventDefault() : onClick}
      {...rest}
    />
  );
}
