/// <reference types="node" />
// The design tokens are checked as text: the colours of spec §2.1 must keep the contrast the spec
// promises, in light and in dark, and the type rules of §2.2 (weights 400, 500 and 600 only, sizes
// in rem) must hold in every stylesheet.
import { readdirSync, readFileSync } from "node:fs";

const STYLES = `${import.meta.dirname}/`;

function read(name: string): string {
  // Comments may mention old values; only declarations count.
  return readFileSync(STYLES + name, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The custom properties declared in the block whose selector is exactly `selector`. */
function block(css: string, selector: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors!.trim() !== selector) continue;
    for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      found.set(name!, value!.trim());
    }
  }
  return found;
}

/** A colour as red, green and blue from 0 to 255; only the plain `#rgb` and `#rrggbb` forms. */
function rgb(colour: string): [number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour)?.[1];
  if (!hex) throw new Error(`Not a plain hex colour: ${colour}`);
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

/** WCAG 2.x relative luminance. */
function luminance(colour: string): number {
  const [r, g, b] = rgb(colour).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const css = read("tokens.css");
const light = block(css, ":root");
// Dark values override the light ones; anything not overridden stays as in light.
const dark = new Map([...light, ...block(css, ".dark")]);

function token(mode: Map<string, string>, name: string): string {
  const value = mode.get(name);
  if (!value) throw new Error(`Missing token ${name}`);
  return value;
}

test("the helper knows the reference contrasts", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrast("#fff", "#fff")).toBe(1);
});

describe.each([
  ["light", light],
  ["dark", dark],
])("%s colours", (_name, mode) => {
  test.each(["--ink", "--ink-2", "--danger"])("%s is text on bg, raised and fill (4.5:1)", (text) => {
    for (const surface of ["--bg", "--raised", "--fill"]) {
      expect(contrast(token(mode, text), token(mode, surface))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("mark-2 is a visible mark on bg and raised (3:1)", () => {
    for (const surface of ["--bg", "--raised"]) {
      expect(contrast(token(mode, "--mark-2"), token(mode, surface))).toBeGreaterThanOrEqual(3);
    }
  });

  test("text on a primary button reads (4.5:1)", () => {
    expect(contrast(token(mode, "--on-ink"), token(mode, "--ink"))).toBeGreaterThanOrEqual(4.5);
  });

  test("the words Personal best read on bg (4.5:1)", () => {
    expect(contrast(token(mode, "--brass-text"), token(mode, "--bg"))).toBeGreaterThanOrEqual(4.5);
  });
});

test("light and dark use the spec's background colours", () => {
  expect(token(light, "--bg").toUpperCase()).toBe("#F6F6F7");
  expect(token(dark, "--bg").toUpperCase()).toBe("#111315");
});

test("spacing, radii, motion and both fonts exist", () => {
  const names = [
    ...Array.from({ length: 9 }, (_, i) => `--space-${i + 1}`),
    "--radius-row",
    "--radius-menu",
    "--radius-group",
    "--radius-sheet",
    "--smooth",
    "--snappy",
    "--drop",
    "--font",
    "--font-plate",
  ];
  for (const name of names) expect(light.has(name), name).toBe(true);
  expect(token(light, "--space-9")).toBe("48px");
  expect(token(light, "--font")).toContain("-apple-system");
  expect(token(light, "--font-plate")).toContain("Golos Text");
});

test("the old names live in one block for :root and .dark, so they flip in dark", () => {
  const aliases = block(css, ":root,\n.dark");
  for (const name of ["--sand", "--bar", "--dusk-900", "--mist-100", "--soft", "--paper", "--mute"]) {
    expect(aliases.has(name), name).toBe(true);
  }
});

const sheets = readdirSync(STYLES).filter((name) => name.endsWith(".css"));

test.each(sheets)("%s uses only the weights 400, 500 and 600", (sheet) => {
  const text = read(sheet);
  const weights = [
    ...[...text.matchAll(/font-weight\s*:\s*([^;}]+)/g)].map((m) => m[1]!.trim()),
    ...[...text.matchAll(/--weight-[\w-]+\s*:\s*([^;}]+)/g)].map((m) => m[1]!.trim()),
    ...[...text.matchAll(/[\s;{]font\s*:\s*([^;}]+)/g)]
      .map((m) => /^(\d{3})\s/.exec(m[1]!.trim())?.[1])
      .filter((w): w is string => w !== undefined),
  ].filter((w) => !w.startsWith("var("));
  for (const weight of weights) expect(["400", "500", "600", "inherit"]).toContain(weight);
});

test.each(sheets)("%s gives every font size in rem, never px", (sheet) => {
  const text = read(sheet);
  const sizes = [
    ...[...text.matchAll(/font-size\s*:\s*([^;}]+)/g)].map((m) => m[1]!),
    ...[...text.matchAll(/--text-[\w-]+\s*:\s*([^;}]+)/g)].map((m) => m[1]!),
    ...[...text.matchAll(/[\s;{]font\s*:\s*([^;}]+)/g)].map((m) => m[1]!),
  ];
  for (const size of sizes) expect(size).not.toMatch(/\d(\.\d+)?px/);
});
