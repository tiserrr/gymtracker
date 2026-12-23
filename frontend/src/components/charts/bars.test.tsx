// The three small ones that print their own values: HorizontalBars, Split and ResultBars.
import { render, screen, within } from "@testing-library/react";

import { HorizontalBars } from "./HorizontalBars";
import { type Result, ResultBars } from "./ResultBars";
import { Split } from "./Split";

const widths = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLElement>(`.${name}`)].map((bar) => bar.style.width);

test("horizontal bars are a table with every value in it", () => {
  const { container } = render(
    <HorizontalBars
      title="Sets per muscle"
      items={[
        { label: "Back", value: 138 },
        { label: "Chest", value: 69 },
        { label: "Calves", value: 0 },
      ]}
      format={(v) => `${v} sets`}
    />,
  );
  const table = screen.getByRole("table", { name: "Sets per muscle" });
  expect(within(table).getAllByRole("rowheader").map((r) => r.textContent)).toEqual(["Back", "Chest", "Calves"]);
  expect(within(table).getAllByRole("row")[0]).toHaveTextContent("138 sets");
  expect(widths(container, "bars__bar")).toEqual(["100%", "50%"]);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("horizontal bars: only zeros, or nothing", () => {
  const { container, rerender } = render(
    <HorizontalBars title="Sets" items={[{ label: "Back", value: 0 }]} format={String} />,
  );
  expect(widths(container, "bars__bar")).toEqual([]);
  rerender(<HorizontalBars title="Sets" items={[]} format={String} />);
  expect(container).toBeEmptyDOMElement();
});

test.each([
  [102, 168, ["37.78%", "62.22%"]],
  [66, 0, ["100%"]],
  [0, 30, ["100%"]],
  [0, 0, []],
  [0.5, 0, ["100%"]],
])("split %d against %d", (left, right, expected) => {
  const { container } = render(
    <Split left={{ label: "Push", value: left }} right={{ label: "Pull", value: right }} />,
  );
  expect(container).toHaveTextContent(`Push ${left}`);
  expect(container).toHaveTextContent(`Pull ${right}`);
  expect(widths(container, "split__bar")).toEqual(expected);
});

test("result bars: the last six, tall only for better than the time before, hidden from screen readers", () => {
  const results: Result[] = ["better", "first", "better", "same", "less", "better", "better"];
  const { container } = render(<ResultBars results={results} />);
  const bars = [...container.querySelectorAll(".result-bars i")];
  expect(bars.map((b) => b.classList.contains("is-up"))).toEqual([false, true, false, false, true, true]);
  expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
});

test("result bars: nothing without results", () => {
  const { container } = render(<ResultBars results={[]} />);
  expect(container).toBeEmptyDOMElement();
});
