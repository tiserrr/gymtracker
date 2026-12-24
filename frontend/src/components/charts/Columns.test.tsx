import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { stubChartSize } from "../../test/chartSize";
import { type Column, Columns, type ColumnsProps } from "./Columns";
import { textWidth } from "./layout";

const plates: Column[] = [
  { label: "Sep", value: 1, detail: "September: 1 plate" },
  { label: "Oct", value: 10, detail: "October: 10 plates" },
  { label: "Nov", value: 6, detail: "November: 6 plates" },
  { label: "Dec", value: 5, detail: "December: 5 plates" },
];
const workouts: Column[] = [
  { label: "A", name: "Day A, 7 December", value: 68, target: 62, detail: "Day A, 7 December: 68 min, plan 62 min" },
  { label: "B", name: "Day B, 9 December", value: 57, detail: "Day B, 9 December: 57 min" },
];

function renderColumns(items = plates, over: Partial<ColumnsProps> = {}) {
  return render(<Columns title="Plates won by month" items={items} format={String} {...over} />);
}

const chart = () => screen.getByRole("img");
const texts = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll(`.${name}`)].map((t) => t.textContent);

afterEach(() => vi.unstubAllGlobals());

test("draws a column for each value, at most 24 px wide with radius 3", () => {
  const { container } = renderColumns();
  const columns = [...container.querySelectorAll(".chart__column")];
  expect(columns).toHaveLength(4);
  for (const column of columns) {
    expect(Number(column.getAttribute("width"))).toBeLessThanOrEqual(24);
    expect(column).toHaveAttribute("rx", "3");
  }
  const heights = columns.map((c) => Number(c.getAttribute("height")));
  expect(heights[1]! / heights[3]!).toBeCloseTo(2);
});

test("prints the highest and the last value, and every label that fits", () => {
  const { container } = renderColumns();
  expect(texts(container, "chart__value")).toEqual(["10", "5"]);
  expect(texts(container, "chart__date")).toEqual(["Sep", "Oct", "Nov", "Dec"]);
});

test("many columns on a phone label only the first and the last", () => {
  stubChartSize(246);
  const weeks = Array.from({ length: 12 }, (_, i) => ({ label: `${i + 1} Nov`, value: i, detail: `${i}` }));
  const { container } = renderColumns(weeks);
  expect(texts(container, "chart__date")).toEqual(["1 Nov", "12 Nov"]);
});

/** Where the printed last value begins and ends, and where the column before it ends. */
function lastValue(container: HTMLElement, em: number) {
  const value = [...container.querySelectorAll(".chart__value")].at(-1)!;
  const half = textWidth(value.textContent!, em) / 2;
  const x = Number(value.getAttribute("x"));
  const before = [...container.querySelectorAll(".chart__column")].at(-2)!;
  return {
    from: x - half,
    to: x + half,
    before: Number(before.getAttribute("x")) + Number(before.getAttribute("width")),
  };
}

// The last value is wider than its column's place, and the column before it is taller.
const weeks = [18, 18, 18, 18, 18, 18, 18, 18, 18, 18, 21.1, 13.9].map((value, i) => ({
  label: `${i + 1} Nov`,
  value,
  detail: `${value}`,
}));

test("the last value starts clear of the taller column before it, the columns making room", () => {
  stubChartSize(200, 13);
  const { container } = renderColumns(weeks);
  expect(texts(container, "chart__value")).toEqual(["21.1", "13.9"]);
  const last = lastValue(container, 13);
  expect(last.from).toBeGreaterThanOrEqual(last.before + 2);
  expect(last.to).toBeLessThanOrEqual(200);
});

test("with room enough the last value stands over the middle of its column", () => {
  stubChartSize(600, 13);
  const { container } = renderColumns(weeks);
  const column = [...container.querySelectorAll(".chart__column")].at(-1)!;
  const middle = Number(column.getAttribute("x")) + Number(column.getAttribute("width")) / 2;
  const value = [...container.querySelectorAll(".chart__value")].at(-1)!;
  expect(Number(value.getAttribute("x"))).toBeCloseTo(middle);
});

test("in text too large to make room the last value is left to the reading and the table", () => {
  stubChartSize(200, 60);
  const { container } = renderColumns(weeks);
  expect(texts(container, "chart__value")).toEqual(["21.1"]);
});

test("a target line only where a target is given", () => {
  const { container, unmount } = renderColumns();
  expect(container.querySelector(".chart__target")).not.toBeInTheDocument();
  expect(container.querySelector(".chart__tick")).not.toBeInTheDocument();
  unmount();
  const time = renderColumns(workouts);
  expect(time.container.querySelectorAll(".chart__target")).toHaveLength(1);
  // Measured against a plan, the columns stand on an axis from zero.
  expect(texts(time.container, "chart__tick")[0]).toBe("0");
});

test("a target above every column is inside the drawing", () => {
  const { container } = renderColumns([{ label: "A", value: 40, target: 90, detail: "40 of 90" }]);
  expect(Number(container.querySelector(".chart__target")!.getAttribute("y"))).toBeGreaterThan(0);
});

test("a value of 0 draws no column and divides nothing by zero", () => {
  const { container, unmount } = renderColumns([{ label: "Sep", value: 0, detail: "None" }, ...plates]);
  expect(container.querySelectorAll(".chart__column")).toHaveLength(4);
  unmount();
  const zeros = renderColumns(plates.map((p) => ({ ...p, value: 0 })));
  expect(zeros.container.querySelectorAll(".chart__column")).toHaveLength(0);
  expect(zeros.container.innerHTML).not.toMatch(/NaN|Infinity/);
});

test("an empty list draws nothing", () => {
  const { container } = renderColumns([]);
  expect(container).toBeEmptyDOMElement();
});

test("is an image named by its title, its highest and its last column", () => {
  renderColumns();
  expect(chart()).toHaveAccessibleName(
    "Plates won by month. Highest, October: 10 plates. Latest, December: 5 plates.",
  );
});

test("the name says so when the last column is the highest", () => {
  renderColumns(plates.slice(0, 2));
  expect(chart()).toHaveAccessibleName("Plates won by month. Latest and highest, October: 10 plates.");
});

test("one column is named once", () => {
  renderColumns(plates.slice(0, 1));
  expect(chart()).toHaveAccessibleName("Plates won by month. September: 1 plate.");
});

test("side by side, the highest value is printed a line above the last one", () => {
  stubChartSize(246);
  const values = [...Array.from({ length: 10 }, () => 12), 18.6, 18.3];
  const { container } = renderColumns(values.map((value) => ({ label: "1 Nov", value, detail: "" })));
  const [highest, last] = [...container.querySelectorAll(".chart__value")].map((v) => Number(v.getAttribute("y")));
  expect(last! - highest!).toBeGreaterThanOrEqual(13);
});

test.each([160, 300, 800])("%d planned workouts on a phone stay a chart that can be read", async (count) => {
  const user = userEvent.setup();
  stubChartSize(350);
  const many = Array.from({ length: count }, (_, i) => ({
    label: "ABC"[i % 3]!,
    value: 40 + (i % 25),
    target: [62, 58, 44][i % 3]!,
    detail: `Workout ${i + 1}`,
  }));
  const { container } = renderColumns(many);
  const box = (rect: Element) => ["x", "width", "height"].map((name) => Number(rect.getAttribute(name)));
  for (const rect of container.querySelectorAll("rect")) {
    const [x, width, height] = box(rect);
    expect(width).toBeGreaterThanOrEqual(1);
    expect(height).toBeGreaterThan(0);
    expect(x).toBeGreaterThanOrEqual(34);
    expect(x! + width!).toBeLessThanOrEqual(350.001);
  }
  const [, column] = box(container.querySelector(".chart__column")!);
  const [, target] = box(container.querySelector(".chart__target")!);
  expect(target).toBeGreaterThanOrEqual(column!);
  // A tap finds the workout at its place, and the keys step to each one beside it.
  const tooltip = () => screen.getByTestId("chart-tooltip");
  fireEvent.pointerDown(chart(), { clientX: 34, pointerType: "touch" });
  expect(tooltip()).toHaveTextContent(/^Workout 1$/);
  fireEvent.pointerDown(chart(), { clientX: 349.9, pointerType: "touch" });
  expect(tooltip()).toHaveTextContent(`Workout ${count}`);
  await user.tab();
  await user.keyboard("{ArrowLeft}");
  expect(tooltip()).toHaveTextContent(`Workout ${count - 1}`);
  // A place under a pixel wide is marked by a line, as in a line chart.
  expect(container.querySelector(".chart__crosshair")).toBeInTheDocument();
});

test("the target of the column being read changes with its band", () => {
  const { container } = renderColumns(workouts);
  expect(container.querySelector(".is-read")).not.toBeInTheDocument();
  fireEvent.pointerMove(chart(), { clientX: 100, pointerType: "mouse" });
  expect(container.querySelector(".chart__band")).toBeInTheDocument();
  expect(container.querySelector(".chart__clear")).toHaveClass("is-read");
  expect(container.querySelector(".chart__target")).toHaveClass("is-read");
});

test("hover, tap, focus and arrow keys show the detail; Escape hides it", async () => {
  const user = userEvent.setup();
  const { container } = renderColumns();
  const tooltip = () => screen.getByTestId("chart-tooltip");
  fireEvent.pointerMove(chart(), { clientX: 10, pointerType: "mouse" });
  expect(tooltip()).toHaveTextContent("September: 1 plate");
  fireEvent.pointerLeave(chart(), { pointerType: "mouse" });
  expect(screen.queryByTestId("chart-tooltip")).not.toBeInTheDocument();
  fireEvent.pointerDown(chart(), { clientX: 200, pointerType: "touch" });
  fireEvent.pointerLeave(chart(), { pointerType: "touch" });
  expect(tooltip()).toHaveTextContent("October: 10 plates");
  await user.keyboard("{Escape}");
  await user.tab();
  expect(container.querySelector("[aria-live]")).toHaveTextContent("December: 5 plates");
  await user.keyboard("{ArrowLeft}");
  expect(tooltip()).toHaveTextContent("November: 6 plates");
  expect(container.querySelector(".chart__band")).toBeInTheDocument();
  // A pointer beyond the last column still reads the last one.
  fireEvent.pointerMove(chart(), { clientX: 5000, pointerType: "mouse" });
  expect(tooltip()).toHaveTextContent("December: 5 plates");
});

test("the table holds the same numbers, with a plan column only for targets", async () => {
  const user = userEvent.setup();
  const { unmount } = renderColumns();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  const rows = () => within(screen.getByRole("table")).getAllByRole("row").map((r) => r.textContent);
  expect(rows()).toEqual(["NameValue", "Sep1", "Oct10", "Nov6", "Dec5"]);
  unmount();
  renderColumns(workouts, { heads: ["Workout", "Real"], format: (v) => `${v} min` });
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  expect(rows()).toEqual(["WorkoutRealPlan", "Day A, 7 December68 min62 min", "Day B, 9 December57 min"]);
});
