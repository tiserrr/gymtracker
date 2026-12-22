// The wall of blocks (spec §2.6): one block per working set, one stack per finished workout,
// stacks side by side with no calendar gaps. Graphite on light, light grey on dark, brass for a
// personal best. Blocks fill from the bottom; the workout's short label stands below. Each
// stack is read as one sentence. Styles in `styles/materials.css`.
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import brassBlock from "../assets/b-bra.png?url";
import lightBlock from "../assets/b-lit.png?url";
import graphiteBlock from "../assets/b-rub.png?url";
import type { Stack } from "../features/workout/rewards";
import { calendarDay, formatDayMonth } from "./charts/dates";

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
  /** Stacks to fade, to pick out others. */
  dim?: (stack: Stack) => boolean;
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

export function Wall({
  stacks,
  block,
  perRow,
  tone = "light",
  landing = 0,
  dim,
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

  return (
    // Safari drops the list role from a list without list styles, so it is restated.
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul className="wall" role="list" style={{ "--wall-block": `${side}px` } as CSSProperties}>
      {stacks.map((stack, index) => {
        const bests = stack.blocks.filter(Boolean).length;
        const said = {
          name: stack.workout_name,
          date: formatDayMonth(calendarDay(stack.date), i18n.language),
          sets: t("wall.sets", { count: stack.blocks.length }),
        };
        // A workout without a personal best leaves that clause out.
        const sentence = bests
          ? t("wall.stack_with_bests", { ...said, bests: t("wall.bests", { count: bests }) })
          : t("wall.stack", said);
        const picture = (
          <>
            <span className="wall__blocks" style={{ width: perRow * (side + gap) - gap, gap }} aria-hidden="true">
              {stack.blocks.map((best, i) => (
                <Block
                  key={i}
                  side={side}
                  src={best ? brassBlock : plainBlock}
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
          <li key={stack.session_id} className={dim?.(stack) ? "wall__stack wall__stack--dim" : "wall__stack"}>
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
function Block({ side, src, landingOrder }: { side: number; src: string; landingOrder: number }) {
  const landing = landingOrder >= 0;
  return (
    <img
      className={landing ? "wall__block wall__block--landing" : "wall__block"}
      src={src}
      alt=""
      style={{ width: side, height: side, ...(landing && ({ "--order": landingOrder } as CSSProperties)) }}
    />
  );
}
