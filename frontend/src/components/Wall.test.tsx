/// <reference types="node" />
import { readFileSync } from "node:fs";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Stack } from "../features/workout/rewards";
import { shortLabel, Wall } from "./Wall";

/** An invented finished workout: `sets` blocks, the ones at `bests` personal bests. */
function stack(id: string, name: string, date: string, sets: number, bests: number[] = []): Stack {
  return {
    session_id: id,
    workout_name: name,
    date,
    blocks: Array.from({ length: sets }, (_, i) => bests.includes(i)),
  };
}

const STACKS = [
  stack("s1", "Day A", "2026-12-05", 20, [3]),
  stack("s2", "Day B", "2026-12-09", 24, [0, 7, 19]),
  stack("s3", "Day C", "2026-12-11", 17),
];

test("each stack is a list item read as one sentence", () => {
  render(<Wall stacks={STACKS} block={14} perRow={5} />);
  const items = within(screen.getByRole("list")).getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(within(items[1]!).getByRole("img", { name: "Day B, 9 December, 24 sets, 3 personal bests" })).toBeInTheDocument();
  expect(within(items[2]!).getByRole("img", { name: "Day C, 11 December, 17 sets" })).toBeInTheDocument();
});

test("the stacks stay a list where list styles are removed (Safari)", () => {
  render(<Wall stacks={STACKS} block={14} perRow={5} />);
  expect(screen.getByRole("list")).toHaveAttribute("role", "list");
});

test("a stack opened by tapping is at least 44 px each way, however few its blocks", () => {
  const css = readFileSync(`${import.meta.dirname}/../styles/materials.css`, "utf8");
  // Every rule for the button itself, wherever it is declared.
  const rule = [...css.matchAll(/\.wall__open\s*\{([^}]*)\}/g)].map((match) => match[1]).join("");
  expect(rule).toMatch(/min-width:\s*44px/);
  expect(rule).toMatch(/min-height:\s*44px/);
});

test("one set and one personal best are singular", () => {
  render(<Wall stacks={[stack("s1", "Upper body", "2026-12-01", 1, [0])]} block={12} perRow={4} />);
  expect(screen.getByRole("img", { name: "Upper body, 1 December, 1 set, 1 personal best" })).toBeInTheDocument();
});

test("a stack is a button only with onOpen", async () => {
  const { rerender } = render(<Wall stacks={STACKS} block={14} perRow={5} />);
  expect(screen.queryByRole("button")).toBeNull();

  const onOpen = vi.fn();
  rerender(<Wall stacks={STACKS} block={14} perRow={5} onOpen={onOpen} />);
  const button = screen.getByRole("button", { name: "Day B, 9 December, 24 sets, 3 personal bests" });
  await userEvent.setup().click(button);
  expect(onOpen).toHaveBeenCalledWith("s2");
});

test("one block per set; brass for a personal best, graphite on light, light grey on dark", () => {
  const { container, rerender } = render(<Wall stacks={STACKS} block={14} perRow={5} />);
  const blocks = (n: number) => [...container.querySelectorAll("li")[n]!.querySelectorAll(".wall__block")];
  expect(blocks(1)).toHaveLength(24);
  const pictures = blocks(1).map((block) => block.getAttribute("src"));
  expect(pictures.filter((src) => /b-bra/.test(src!))).toHaveLength(3);
  expect(pictures[0]).toMatch(/b-bra/);
  expect(pictures[1]).toMatch(/b-rub/);

  rerender(<Wall stacks={STACKS} block={11} perRow={4} tone="dark" />);
  expect(blocks(1)[1]!.getAttribute("src")).toMatch(/b-lit/);
  expect(blocks(1)[0]!.getAttribute("src")).toMatch(/b-bra/);
});

test("the blocks are decoration of the sentence", () => {
  const { container } = render(<Wall stacks={STACKS} block={14} perRow={5} />);
  for (const block of container.querySelectorAll(".wall__block")) expect(block).toHaveAttribute("alt", "");
});

test("a stack is as wide as its row of blocks, never under 9 px a block", () => {
  const { container, rerender } = render(<Wall stacks={STACKS} block={14} perRow={5} />);
  const first = () => container.querySelector<HTMLElement>(".wall__blocks")!;
  // Five blocks of 14 with a 3 px gap.
  expect(first().style.width).toBe("82px");
  rerender(<Wall stacks={STACKS} block={6} perRow={4} />);
  // Raised to 9, with the small 2 px gap.
  expect(first().style.width).toBe("42px");
  expect(container.querySelector<HTMLElement>(".wall__block")!.style.width).toBe("9px");
});

test("`landing` marks the last n blocks", () => {
  const { container } = render(<Wall stacks={STACKS} block={14} perRow={5} landing={17} />);
  const items = container.querySelectorAll("li");
  expect(items[2]!.querySelectorAll(".wall__block--landing")).toHaveLength(17);
  expect(items[1]!.querySelectorAll(".wall__block--landing")).toHaveLength(0);
  expect(container.querySelectorAll(".wall__block--landing")).toHaveLength(17);
});

test("`landing` can reach back into the stack before", () => {
  const { container } = render(<Wall stacks={STACKS} block={14} perRow={5} landing={20} />);
  const items = container.querySelectorAll("li");
  expect(items[2]!.querySelectorAll(".wall__block--landing")).toHaveLength(17);
  const before = [...items[1]!.querySelectorAll(".wall__block")];
  expect(before.slice(-3).every((b) => b.classList.contains("wall__block--landing"))).toBe(true);
  expect(before[20]).not.toHaveClass("wall__block--landing");
});

test("`stepsBack` fades the blocks it picks, brass ones too", () => {
  const { container } = render(
    <Wall stacks={STACKS} block={10} perRow={4} stepsBack={(_, i) => i !== 3} />,
  );
  const back = [...container.querySelector("li")!.querySelectorAll(".wall__block")].map((block) =>
    block.classList.contains("wall__block--back"),
  );
  expect(back.slice(0, 5)).toEqual([true, true, true, false, true]);
});

test("`also` adds to the sentence of a stack", () => {
  render(<Wall stacks={STACKS.slice(2)} block={10} perRow={4} also={() => "2 sets of Squat"} />);
  expect(screen.getByRole("img", { name: "Day C, 11 December, 17 sets, 2 sets of Squat" })).toBeInTheDocument();
});

/** A wall 300 wide whose stacks lie in a row, each name as wide as `names` says. */
function measured(names: number[]) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = (left: number, width: number, top = 0) =>
      ({ left, right: left + width, top, bottom: top + 18, width }) as DOMRect;
    if (this.classList.contains("wall")) return box(0, 300);
    const item = this.closest("li")!;
    const at = [...item.parentElement!.children].indexOf(item);
    // Blocks stand under the names.
    if (this.classList.contains("wall__blocks")) return box(at * 60, 46, 26);
    return box(at * 60, names[at]!);
  });
}

test("a month's name that would run into the next one or past the edge gets room", () => {
  measured([80, 40, 40, 0, 0, 70]);
  const stacks = ["01", "02", "03", "04", "05", "06"].map((month) =>
    stack(`m${month}`, "Day A", `2026-${month}-05`, 4),
  );
  // Months 4 and 5 are said once each as well; their names here take no width.
  const { container } = render(<Wall stacks={stacks} block={10} perRow={4} months />);
  const wide = [...container.querySelectorAll("li")].map((li) => li.classList.contains("wall__stack--wide"));
  expect(wide).toEqual([true, false, false, false, false, true]);
  vi.restoreAllMocks();
});

test("the short label stands below each stack, unless switched off", () => {
  const { container, rerender } = render(<Wall stacks={STACKS} block={14} perRow={5} />);
  const labels = () => [...container.querySelectorAll(".wall__label")].map((p) => p.textContent);
  expect(labels()).toEqual(["A", "B", "C"]);
  rerender(<Wall stacks={STACKS} block={14} perRow={5} labels={false} />);
  expect(labels()).toEqual([]);
});

test.each([
  ["Day B", "B"],
  ["Day A: squat and push", "A"],
  ["day c", "c"],
  ["Upper body", "Upper"],
  ["Shoulders and arms", "Shoul"],
  ["Ноги", "Ноги"],
  ["Push, heavy", "Push"],
  ["Day", "Day"],
  ["  ", ""],
])("shortLabel(%j) is %j", (name, label) => {
  expect(shortLabel(name)).toBe(label);
});

// The sizes the screens draw walls at: Today 14 (5 a row), phone 12 (4), the full wall 10 (4),
// Finish 11 and 14 on dark.
test.each([
  [14, 5, "light"],
  [12, 4, "light"],
  [10, 4, "light"],
  [11, 4, "dark"],
  [14, 5, "dark"],
] as const)("at %i px, %i a row, %s: every set is a block", (block, perRow, tone) => {
  const { container } = render(<Wall stacks={STACKS} block={block} perRow={perRow} tone={tone} />);
  expect(container.querySelectorAll(".wall__block")).toHaveLength(20 + 24 + 17);
  expect(container.querySelector<HTMLElement>(".wall__block")!.style.width).toBe(`${block}px`);
});
