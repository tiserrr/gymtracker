// A list row (spec §2.3, §2.4): something at the start (a photo, an icon), a title with a detail
// under it, and something at the end (a value, a chevron, a switch). With `to` the whole row is one
// link, with `onClick` one button; otherwise it is plain.
import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";

interface RowProps {
  leading?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  to?: LinkProps;
  onClick?: () => void;
  /** The chosen one of a list (it shows a tick): said to screen readers as "current". */
  current?: boolean;
}

export function Row({ leading, title, detail, trailing, to, onClick, current }: RowProps) {
  const parts = (
    <>
      {leading && <span className="row__leading">{leading}</span>}
      <span className="row__text">
        <span className="row__title">{title}</span>
        {detail && <span className="row__detail">{detail}</span>}
      </span>
      {trailing && <span className="row__trailing">{trailing}</span>}
    </>
  );
  if (to) {
    return (
      <Link {...to} className="row row--action" aria-current={current || undefined}>
        {parts}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button
        type="button"
        className="row row--action"
        aria-current={current || undefined}
        onClick={onClick}
      >
        {parts}
      </button>
    );
  }
  return <div className="row">{parts}</div>;
}
