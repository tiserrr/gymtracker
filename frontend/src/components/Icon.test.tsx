import { render } from "@testing-library/react";

import { ICON_NAMES, Icon } from "./Icon";

test.each(ICON_NAMES)("%s is a hidden 24 px drawing in the text colour", (name) => {
  const { container } = render(<Icon name={name} />);
  const svg = container.querySelector("svg")!;
  expect(svg).toHaveAttribute("aria-hidden", "true");
  expect(svg).toHaveAttribute("viewBox", "0 0 24 24");
  expect(svg).toHaveAttribute("stroke", "currentColor");
  expect(svg).toHaveAttribute("stroke-width", "1.75");
  expect(svg.childElementCount).toBeGreaterThan(0);
});

test.each(["settings", "today", "plan", "progress", "exercises"] as const)(
  "the menu icon %s has a filled form for the selected place",
  (name) => {
    const outline = render(<Icon name={name} />).container.innerHTML;
    const filled = render(<Icon name={name} filled />).container.innerHTML;
    expect(filled).not.toBe(outline);
    expect(filled).toContain('fill="currentColor"');
  },
);

test("the selected Today icon has its dot in the middle, as drawn", () => {
  const { container } = render(<Icon name="today" filled />);
  const dot = container.querySelector("circle")!;
  expect([dot.getAttribute("cx"), dot.getAttribute("cy"), dot.getAttribute("r")]).toEqual([
    "12",
    "12",
    "1.9",
  ]);
});
