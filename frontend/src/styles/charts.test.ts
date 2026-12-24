/// <reference types="node" />
// Rules of the charts that only the stylesheet can break.
import { readFileSync } from "node:fs";

const css = readFileSync(`${import.meta.dirname}/charts.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selector: selector!.trim(),
  body: body!,
}));

test("nothing in a chart moves, so reduced motion has nothing to switch off", () => {
  expect(css).not.toMatch(/animation|transition|@keyframes/);
});

test("colours come from the tokens only", () => {
  // A shadow is the one place a plain colour is allowed, as on menus and sheets.
  expect(css.replace(/box-shadow:[^;]*;/g, "")).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
});

test("a brass dot has the ink outline", () => {
  const brass = rules.filter((r) => /fill:\s*var\(--brass\)/.test(r.body));
  expect(brass.map((r) => r.selector)).toEqual([".chart__point.record"]);
  expect(brass[0]!.body).toMatch(/stroke:\s*var\(--ink\)/);
  expect(brass[0]!.body).toMatch(/stroke-width:\s*2/);
});

test("on the band of the column being read the target takes the colour that is readable on it", () => {
  // --mark-2 is under 3:1 on --fill; --ink-2 is over 4.5:1 there (tokens.test.ts).
  const body = (selector: string) => rules.find((r) => r.selector === selector)?.body;
  expect(body(".chart__band")).toMatch(/fill:\s*var\(--fill\)/);
  expect(body(".chart__clear.is-read")).toMatch(/fill:\s*var\(--fill\)/);
  expect(body(".chart__target.is-read")).toMatch(/fill:\s*var\(--ink-2\)/);
});

test("the line is 2.5 px, the switch 44 px high, and a finger can still scroll the page", () => {
  const body = (selector: string) => rules.find((r) => r.selector === selector)!.body;
  expect(body(".chart__line")).toMatch(/stroke-width:\s*2\.5/);
  expect(body(".chart__toggle")).toMatch(/min-height:\s*44px/);
  expect(body(".chart__svg")).toMatch(/touch-action:\s*pan-y pinch-zoom/);
});
