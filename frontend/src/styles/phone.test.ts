/// <reference types="node" />
// Rules that only show on a real iPhone, checked as text because Chromium cannot show them:
// the top of every page keeps clear of the status bar, the scrolling strips move only sideways,
// and no field is small enough for iOS to zoom in when it is tapped.
import { readdirSync, readFileSync } from "node:fs";

const STYLES = `${import.meta.dirname}/`;
const sheets = readdirSync(STYLES).filter((name) => name.endsWith(".css"));

function read(name: string): string {
  return readFileSync(STYLES + name, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

interface Rule {
  /** Its place in the stylesheet: a later rule of the same weight wins. */
  index: number;
  selectors: string[];
  body: string;
  /** The preludes of the at-rules around it, such as "@media (pointer: coarse)". */
  within: string[];
}

/** Every plain rule of a stylesheet, with the at-rules it sits in. */
function rules(css: string): Rule[] {
  const found: Rule[] = [];
  const open: { prelude: string; start: number }[] = [];
  let last = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "{") {
      open.push({ prelude: css.slice(last, i).trim(), start: i + 1 });
      last = i + 1;
    } else if (c === "}") {
      const rule = open.pop()!;
      if (!rule.prelude.startsWith("@")) {
        found.push({
          index: found.length,
          selectors: rule.prelude.split(",").map((s) => s.trim()),
          body: css.slice(rule.start, i),
          within: open.map((o) => o.prelude),
        });
      }
      last = i + 1;
    } else if (c === ";" && open.length === 0) {
      last = i + 1;
    }
  }
  return found;
}

function declared(body: string, property: string): string | undefined {
  return new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+)`).exec(body)?.[1]?.trim();
}

const all = sheets.flatMap((sheet) => rules(read(sheet)).map((rule) => ({ ...rule, sheet })));
const tokens = new Map(
  [...read("tokens.css").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]),
);

// ---- 1 and 2: the top of the page.

test("every use of the top safe area keeps at least 20 px from the status bar", () => {
  for (const sheet of sheets) {
    // A calc adds its own room on top of the inset; a max(20px, …) is the floor itself.
    const rest = read(sheet)
      .replace(/max\(\s*20px\s*,\s*env\(safe-area-inset-top\)\s*\)/g, "")
      .replace(/calc\([^;]*env\(safe-area-inset-top\)[^;]*\)/g, "");
    expect(rest, sheet).not.toContain("env(safe-area-inset-top)");
  }
});

test("the top gap is 20 px or the safe area, whichever is more", () => {
  expect(tokens.get("--top-gap")).toBe("max(20px, env(safe-area-inset-top))");
});

test.each([".demo-line", ".lift", ".rest", ".nothing"])(
  "%s starts its first row below the top gap",
  (selector) => {
    const own = all.filter((rule) => rule.within.length === 0 && rule.selectors.includes(selector));
    const padding = own.map((rule) => declared(rule.body, "padding")).find(Boolean);
    expect(padding, selector).toMatch(/^var\(--top-gap\)\s/);
  },
);

// The page's own top row is 4 px inside its 44 px, so the page starts 2 px above the inset and
// the tools sit 2 px under the status bar, as drawn; without an inset nothing is lower than 20.
test(".frame starts just above the safe area, never under 20 px", () => {
  const own = all.filter((rule) => rule.within.length === 0 && rule.selectors.includes(".frame"));
  const padding = own.map((rule) => declared(rule.body, "padding")).find(Boolean);
  expect(padding).toMatch(/^var\(--page-top-gap\)\s/);
  expect(tokens.get("--page-top-gap")).toBe("max(20px, calc(env(safe-area-inset-top) - 2px))");
});

// ---- 4: strips that scroll sideways do not slide up and down.

test("the scrolling segment strip scrolls only sideways", () => {
  const strip = all.find((rule) => rule.within.length === 0 && rule.selectors.includes(".segments--scroll"))!;
  expect(declared(strip.body, "overflow-x")).toBe("auto");
  expect(declared(strip.body, "overflow-y")).toBe("hidden");
  expect(declared(strip.body, "overscroll-behavior-x")).toBe("contain");
  // Vertical swipes that start on the strip still scroll the page, and pinch zoom still works.
  expect(declared(strip.body, "touch-action")).toBe("pan-x pan-y pinch-zoom");
});

// ---- 6: iOS zooms into a field whose text is under 16 px.

const FIELD = /(^|[\s>+~])(input|textarea|select)\b|__input\b|__select\b/;

/** A font size in rem, when it can be read: a plain rem value or a type token. */
function rem(size: string): number | undefined {
  const value = size.startsWith("var(") ? tokens.get(/var\((--[\w-]+)\)/.exec(size)![1]!) : size;
  const match = value && /^(\d*\.?\d+)rem$/.exec(value);
  return match ? Number(match[1]) : undefined;
}

const coarse = (rule: { within: string[] }) => rule.within.some((at) => /pointer:\s*coarse/.test(at));

test("on touch screens no field is under 16 px, so tapping one never zooms in", () => {
  const small = all.filter(
    (rule) =>
      !coarse(rule) &&
      rule.selectors.some((s) => FIELD.test(s) && !s.includes("::")) &&
      (rem(declared(rule.body, "font-size") ?? "") ?? 1) < 1,
  );
  expect(small.length).toBeGreaterThan(0); // the 15 px fields of the approved look
  for (const rule of small) {
    for (const selector of rule.selectors.filter((s) => FIELD.test(s) && !s.includes("::"))) {
      // In the same sheet and after it, so the stylesheet order cannot undo it.
      const raised = all.some(
        (r) =>
          r.sheet === rule.sheet &&
          r.index > rule.index &&
          coarse(r) &&
          r.selectors.includes(selector) &&
          (rem(declared(r.body, "font-size") ?? "") ?? 0) >= 1,
      );
      expect(raised, `${rule.sheet}: ${selector}`).toBe(true);
    }
  }
});
