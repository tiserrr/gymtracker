/// <reference types="node" />
// Rules of the Progress screen that only the stylesheet can break.
import { readFileSync } from "node:fs";

const css = readFileSync(`${import.meta.dirname}/progress.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("a section that stands alone on a computer keeps the left half", () => {
  // auto-fill keeps the empty column; auto-fit would let the lone section fill the width.
  const columns = /\.progress-desk \.progress-cols \{\s*grid-template-columns:([^;]+);/.exec(css)![1];
  expect(columns).toContain("auto-fill");
  expect(columns).toContain("50% - 30px"); // never more than two
});
