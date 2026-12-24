// The wall of blocks (spec §2.6): one block per working set, one stack per finished workout,
// stacks side by side with no calendar gaps. Graphite on light, light grey on dark, brass for a
// personal best. Blocks fill from the bottom; the workout's short label stands below. Each
// stack is read as one sentence. The full wall (Progress) also names the months and lets the
// blocks of other lifts step back. Styles in `styles/materials.css`.
import { type CSSProperties, type RefObject, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import brassBlock from "../assets/b-bra.png?url";
import lightBlock from "../assets/b-lit.png?url";
import graphiteBlock from "../assets/b-rub.png?url";
import type { Stack } from "../features/workout/rewards";
import { calendarDay, formatDayMonth, notThisYear } from "./charts/dates";

interface WallProps {
  /** Oldest first. */
  stacks: Stack[];
  /** A block's side in px: Today 14, phone 12, the full wall 10. Never drawn under 9. */
  block: number;
  /** Blocks in one row of a stack: Today 5, elsewhere 4. */
  perRow: number;
  /** "light" screens show graphite blocks, the dark workout light grey ones. */
  tone?: "light" | "dark";
  /** The last n blocks land (a workout just finished). */
  landing?: number;
  /** Blocks to fade, to pick out the others. */
  stepsBack?: (stack: Stack, block: number) => boolean;
  /** More to say at the end of a stack's sentence. */
  also?: (stack: Stack) => string;
  /** The month's name above its first stack, with the year when it is not this one. */
  months?: boolean;
  /** Makes each stack a button that opens that workout. */
  onOpen?: (sessionId: string) => void;
  /** The short label under each stack; Finish leaves it out. */
  labels?: boolean;
}

const SMALLEST_BLOCK = 9;
/** Longest short label, in letters. */
const LABEL_LETTERS = 5;

/** "Day B" -> "B"; any other name its first word, at most five letters ("Upper body" -> "Upper"). */
export function shortLabel(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[\p{P}]+$/u, ""))
    .filter(Boolean);
  const [first = "", second] = words;
  if (first.toLowerCase() === "day" && second) return second;
  return [...first].slice(0, LABEL_LETTERS).join("");
}

/** Where each stack's first block falls when the wall's blocks are counted from the first. */
function firstBlocks(stacks: Stack[]): number[] {
  const starts: number[] = [];
  let count = 0;
  for (const stack of stacks) {
    starts.push(count);
    count += stack.blocks.length;
  }
  return starts;
}

/** Each stack's month name, "" except above the first stack of a month. */
function monthNames(stacks: Stack[], locale: string): string[] {
  let before = "";
  return stacks.map((stack) => {
    const month = stack.date.slice(0, 7);
    if (month === before) return "";
    before = month;
    const day = calendarDay(stack.date);
    const year = notThisYear(day) ? "numeric" : undefined;
    return new Intl.DateTimeFormat(locale, { month: "long", year, timeZone: "UTC" }).format(day);
  });
}

/** How many stacks after its own a month's name can reach, in the largest text. */
const NAME_REACH = 3;

/**
 * A month's name is wider than a stack and hangs over the ones after it. Where it would cross a
 * later name or its blocks, or the wall's edge, its stack is widened to hold it, which moves the
 * others along (to the next row if need be).
 */
function fitMonths(list: HTMLUListElement) {
  const items = Array.from(list.children);
  items.forEach((item) => item.classList.remove("wall__stack--wide"));
  const edge = list.getBoundingClientRect().right;
  items.forEach((item, i) => {
    const name = item.querySelector(".wall__month > span");
    if (!name?.textContent) return;
    const box = name.getBoundingClientRect();
    const crosses = (other: Element | null) => {
      if (!other) return false;
      const o = other.getBoundingClientRect();
      return o.width > 0 && o.left < box.right + 4 && o.right > box.left && o.top < box.bottom && o.bottom > box.top;
    };
    const next = items.slice(i + 1, i + 1 + NAME_REACH);
    const crowded = next.some(
      (later) => crosses(later.querySelector(".wall__month > span")) || crosses(later.querySelector(".wall__blocks")),
    );
    if (crowded || box.right > edge + 0.5) item.classList.add("wall__stack--wide");
  });
}

function useFittedMonths(list: RefObject<HTMLUListElement | null>, months: boolean, stacks: Stack[]) {
  useLayoutEffect(() => {
    const element = list.current;
    if (!months || !element) return;
    const fit = () => fitMonths(element);
    fit();
    // Not every test environment has one; a browser does.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [list, months, stacks]);
}

export function Wall({
  stacks,
  block,
  perRow,
  tone = "light",
  landing = 0,
  stepsBack,
  also,
  months = false,
  onOpen,
  labels = true,
}: WallProps) {
  const { t, i18n } = useTranslation();
  const side = Math.max(block, SMALLEST_BLOCK);
  const gap = side >= 12 ? 3 : 2;
  const plainBlock = tone === "dark" ? lightBlock : graphiteBlock;

  // Counted over the whole wall, so landing can reach back into the stack before.
  const starts = firstBlocks(stacks);
  const total = stacks.reduce((sum, stack) => sum + stack.blocks.length, 0);
  const firstLanding = total - landing;
  const names = months ? monthNames(stacks, i18n.language) : [];
  const list = useRef<HTMLUListElement>(null);
  useFittedMonths(list, months, stacks);

  return (
    // Safari drops the list role from a list without list styles, so it is restated.
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul className="wall" role="list" ref={list} style={{ "--wall-block": `${side}px` } as CSSProperties}>
      {stacks.map((stack, index) => {
        const day = calendarDay(stack.date);
        const bests = stack.blocks.filter(Boolean).length;
        const said = {
          name: stack.workout_name,
          date: formatDayMonth(day, i18n.language, months && notThisYear(day)),
          sets: t("wall.sets", { count: stack.blocks.length }),
        };
        // A workout without a personal best leaves that clause out.
        let sentence = bests
          ? t("wall.stack_with_bests", { ...said, bests: t("wall.bests", { count: bests }) })
          : t("wall.stack", said);
        if (also) sentence = t("wall.also", { sentence, more: also(stack) });
        const picture = (
          <>
            <span className="wall__blocks" style={{ width: perRow * (side + gap) - gap, gap }} aria-hidden="true">
              {stack.blocks.map((best, i) => (
                <Block
                  key={i}
                  side={side}
                  src={best ? brassBlock : plainBlock}
                  back={stepsBack?.(stack, i) ?? false}
                  landingOrder={starts[index]! + i - firstLanding}
                />
              ))}
            </span>
            {labels && (
              <span className="wall__label" aria-hidden="true">
                {shortLabel(stack.workout_name)}
              </span>
            )}
          </>
        );
        return (
          <li key={stack.session_id} className="wall__stack">
            {months && (
              <span className="wall__month" aria-hidden="true">
                <span>{names[index]}</span>
              </span>
            )}
            {onOpen ? (
              <button
                type="button"
                className="wall__open"
                aria-label={sentence}
                onClick={() => onOpen(stack.session_id)}
              >
                {picture}
              </button>
            ) : (
              <span className="wall__picture" role="img" aria-label={sentence}>
                {picture}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One block. A landing block (order 0 or more) drops in after the ones before it. */
function Block(props: { side: number; src: string; back: boolean; landingOrder: number }) {
  const { side, src, back, landingOrder } = props;
  const landing = landingOrder >= 0;
  const classes = ["wall__block", landing && "wall__block--landing", back && "wall__block--back"];
  return (
    <img
      className={classes.filter(Boolean).join(" ")}
      src={src}
      alt=""
      style={{ width: side, height: side, ...(landing && ({ "--order": landingOrder } as CSSProperties)) }}
    />
  );
}
