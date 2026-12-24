/// <reference types="node" />
// The old look is gone and stays gone: no colour name of before the redesign, no hex colour
// outside the tokens, Golos only on plates, no custom property without a value and no class in a
// stylesheet that no component uses. Checked as text over every file of `src` but the tests.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dirname, "..");
const ROOT = join(SRC, "..");

/** Files by their path from `frontend/`, comments left in. */
const files = new Map(
  [
    ...readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(css|tsx?)$/.test(name))
      // The tests, their helpers and the generated API types draw nothing.
      .filter((name) => !/\.test\.|^test[/\\]|test-setup|schema\.d\.ts/.test(name))
      .map((name) => join(SRC, name)),
    join(ROOT, "index.html"),
    join(ROOT, "vite.config.ts"),
  ].map((path) => [relative(ROOT, path).replaceAll("\\", "/"), readFileSync(path, "utf8")]),
);

/** Without comments, which may speak of values. `//` only at a line's start: URLs have it too. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|^\s*\/\/.*$/gm, "");

const sheets = [...files].filter(([path]) => path.endsWith(".css"));
const scripts = [...files].filter(([path]) => /^src\/.*\.tsx?$/.test(path));

/** Every "path: match" of `pattern`, so a failure says where to look. */
function found(pattern: RegExp, among: Iterable<[string, string]>, read = code): string[] {
  return [...among].flatMap(([path, text]) =>
    [...read(text).matchAll(pattern)].map((match) => `${path}: ${match[0]}`),
  );
}

test("no name of the old look is left, in code or in comments", () => {
  // A custom property, not a modifier such as `state--error`.
  const variables =
    /(?<![\w-])--(dusk-\d+|mist-\d+|field-(lift|rest)|paper|soft(-2)?|line(-soft)?|input|hover|control-edge|grip|scrim|mute|on-dusk(-mute)?|bar|sand|select(-edge)?|warn-bg|focus-on-light|error|text-(xs|sm|md|base|lg|xl|2xl|3xl|display(-sm)?|figure|clock)|space-field-bottom|radius-(sm|md|lg|pill)|target|button-height|round-button)(?![\w-])/g;
  expect(found(variables, files, (text) => text)).toEqual([]);
  expect(found(/\b(dusk|mist|sand)\b/gi, files, (text) => text)).toEqual([]);
});

/** Where a CSS variable cannot work, a colour is written out. */
const HEX_ALLOWED = new Map([
  ["src/styles/tokens.css", "it defines the colours"],
  ["src/components/Logo.tsx", "the logo's own metal, the same everywhere (spec §2.9)"],
  ["src/lib/themeColor.ts", "the browser's bars take a value, not a variable"],
  ["index.html", "the bars' colour before any stylesheet has loaded"],
  ["vite.config.ts", "the installed app's manifest is JSON"],
]);

test("colours are written in the tokens only", () => {
  const others = [...files].filter(([path]) => !HEX_ALLOWED.has(path));
  expect(found(/#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi, others)).toEqual([]);
});

test("Golos is the plate lettering's font and nothing else's", () => {
  // tokens.css names the family, main.tsx loads it and materials.css letters the plate.
  const golos = found(/.*golos.*/gi, files).map((line) => line.split(": ")[0]);
  expect([...new Set(golos)].sort()).toEqual(["src/main.tsx", "src/styles/tokens.css"]);
  // Once: a second use beside the token would not show in the file names.
  expect(golos.filter((path) => path === "src/styles/tokens.css")).toHaveLength(1);
  expect(found(/var\(--font-plate\)/g, files)).toEqual(["src/styles/materials.css: var(--font-plate)"]);
});

test("every var() has a definition", () => {
  // In a stylesheet, or set on an element by a component: `"--wall-block": ...`.
  const defined = new Set([
    ...sheets.flatMap(([, text]) => [...code(text).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])),
    ...scripts.flatMap(([, text]) => [...code(text).matchAll(/"(--[\w-]+)"/g)].map((m) => m[1])),
  ]);
  const used = [...files].flatMap(([path, text]) =>
    [...code(text).matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => ({ path, name: m[1]! })),
  );
  expect(used.filter(({ name }) => !defined.has(name))).toEqual([]);
});

/** The class names in the selectors of every stylesheet. */
function classes(): Set<string> {
  const names = new Set<string>();
  for (const [, text] of sheets) {
    for (const [, selector] of code(text).matchAll(/([^{};]+)\{/g)) {
      if (selector!.trim().startsWith("@")) continue;
      // Not the dots inside an attribute's value.
      for (const m of selector!.replace(/"[^"]*"/g, "").matchAll(/\.([a-z_][\w-]*)/gi)) {
        names.add(m[1]!);
      }
    }
  }
  return names;
}

// It reads words, not markup: a class passes if its name is a word of any string in any component,
// so an unused ".next" would pass. It catches the names that nothing says at all.
test("every class in a stylesheet is one a component uses", () => {
  // The words of every string in a component; a class is one of them...
  const strings = scripts
    .filter(([path]) => !path.startsWith("src/i18n/"))
    .map(([, text]) => {
      const literals = code(text).match(/"[^"\n]*"|`[^`]*`/g) ?? [];
      return new Set(literals.flatMap((literal) => literal.split(/[^\w-]+/)));
    });
  const words = new Set(strings.flatMap((set) => [...set]));
  // ...or is built from parts, `button--${variant}`: then the file that builds it must also
  // hold the last part, "primary".
  const built = new Set(
    scripts.flatMap(([, text]) => {
      const source = code(text);
      const parts = source.match(/"[\w-]+"/g) ?? [];
      return [...source.matchAll(/([\w-]+--)\$\{/g)].flatMap((start) =>
        parts.map((part) => start[1] + part.slice(1, -1)),
      );
    }),
  );
  expect([...classes()].filter((name) => !words.has(name) && !built.has(name))).toEqual([]);
});
