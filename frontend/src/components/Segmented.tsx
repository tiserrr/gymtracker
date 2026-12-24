// A segmented control (spec §2.4): 2 to 6 short choices, one of them chosen. It is a radio group:
// only the chosen segment is in the tab order and the arrow keys move the choice, going round at
// either end. With `scroll` it is a strip that scrolls sideways (the six Progress views on the
// phone). With `linkFor` the choices are views with an address of their own: then they are links,
// the chosen one the current page, and Back returns to the one before.
import { Link, type LinkProps } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useRef } from "react";

interface SegmentedProps<T extends string> {
  options: { value: T; label: string }[];
  value: T;
  /** Names the group for screen readers. */
  label: string;
  scroll?: boolean;
}

type Chosen<T> =
  | { onChange: (value: T) => void; linkFor?: undefined }
  | { linkFor: (value: T) => LinkProps; onChange?: undefined };

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  scroll = false,
  linkFor,
}: SegmentedProps<T> & Chosen<T>) {
  const group = useRef<HTMLDivElement>(null);
  const at = options.findIndex((option) => option.value === value);

  // The chosen one is scrolled into sight: sideways only, so the page stays where it is.
  useEffect(() => {
    const strip = group.current;
    const item = strip?.querySelectorAll<HTMLElement>(".segments__item")[at];
    if (!scroll || !strip || !item) return;
    const [outer, inner] = [strip.getBoundingClientRect(), item.getBoundingClientRect()];
    strip.scrollLeft += inner.left - outer.left - (outer.width - inner.width) / 2;
  }, [scroll, at]);

  const choose = (index: number) => {
    onChange!(options[index]!.value);
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[index]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const last = options.length - 1;
    let next: number | undefined;
    if (event.key in STEP) next = (at + STEP[event.key]! + options.length) % options.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    if (next === undefined) return;
    event.preventDefault();
    choose(next);
  };

  const className = scroll ? "segments segments--scroll" : "segments";

  if (linkFor) {
    return (
      <nav ref={group} aria-label={label} className={className}>
        {options.map((option) => (
          <Link
            key={option.value}
            {...linkFor(option.value)}
            // Otherwise a Link calls itself current whenever the address has its values.
            activeOptions={{ exact: true, includeSearch: true }}
            aria-current={option.value === value ? "page" : undefined}
            className="segments__item"
          >
            {option.label}
          </Link>
        ))}
      </nav>
    );
  }

  return (
    <div ref={group} role="radiogroup" aria-label={label} className={className}>
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            // When nothing matches, the first segment takes the focus.
            tabIndex={checked || (at === -1 && index === 0) ? 0 : -1}
            className="segments__item"
            onKeyDown={onKeyDown}
            onClick={() => onChange!(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
