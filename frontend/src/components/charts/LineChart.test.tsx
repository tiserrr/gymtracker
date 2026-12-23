import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { stubChartSize } from "../../test/chartSize";
import { type ChartPoint, LineChart, type LineChartProps } from "./LineChart";

const kg = (y: number) => `${y} kg`;
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);

const points: ChartPoint[] = [
  { x: utc("2026-11-18"), y: 70 },
  { x: utc("2026-11-25"), y: 72.5, record: true },
  { x: utc("2026-12-02"), y: 72.5 },
  { x: utc("2026-12-09"), y: 75, record: true },
];

function renderChart(over: Partial<LineChartProps> = {}) {
  return render(<LineChart title="Barbell squat, heaviest set" points={points} format={kg} {...over} />);
}

const chart = () => screen.getByRole("img");
const tooltip = () => screen.getByTestId("chart-tooltip");
const hidden = () => expect(screen.queryByTestId("chart-tooltip")).not.toBeInTheDocument();
const live = (container: HTMLElement) => container.querySelector("[aria-live]")!;
const ticks = (container: HTMLElement) =>
  [...container.querySelectorAll(".chart__tick")].map((t) => t.textContent);
const dates = (container: HTMLElement) =>
  [...container.querySelectorAll(".chart__date")].map((t) => t.textContent);

afterEach(() => vi.unstubAllGlobals());

test("is an image named by its title, its first and its last value", () => {
  renderChart();
  expect(chart()).toHaveAccessibleName(
    "Barbell squat, heaviest set. From 18 November: 70 kg, to 9 December: 75 kg.",
  );
});

test("with no points says so instead of drawing", () => {
  renderChart({ points: [] });
  expect(screen.getByText("No sessions yet")).toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

// ---- Drawing.

test("only personal bests and the last point have a dot; brass has the ink outline", () => {
  const { container } = renderChart({ points: [...points, { x: utc("2026-12-16"), y: 74 }] });
  expect(container.querySelectorAll("circle.chart__point.record")).toHaveLength(2);
  expect(container.querySelectorAll("circle.chart__point:not(.record)")).toHaveLength(1);
});

test("a last point that is a personal best is brass, once", () => {
  const { container } = renderChart();
  const last = [...container.querySelectorAll("circle.chart__point")].at(-1)!;
  expect(container.querySelectorAll("circle.chart__point")).toHaveLength(2);
  expect(last).toHaveClass("record");
});

test("one point draws a dot, no line and its date once", () => {
  const { container } = renderChart({ points: [{ x: utc("2026-12-09"), y: 40 }] });
  expect(container.querySelectorAll("circle.chart__point")).toHaveLength(1);
  expect(container.querySelector(".chart__line")).not.toBeInTheDocument();
  expect(dates(container)).toEqual(["9 Dec"]);
  expect(chart()).toHaveAccessibleName("Barbell squat, heaviest set. 9 December: 40 kg.");
  expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
});

test("equal values draw a level line without dividing by zero", () => {
  const { container } = renderChart({ points: points.map((p) => ({ ...p, y: 60 })) });
  expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  const d = container.querySelector(".chart__line")!.getAttribute("d")!;
  expect(new Set([...d.matchAll(/ ([\d.]+)/g)].map((m) => m[1])).size).toBe(1);
});

test("weeks without training are one straight line, not a zero", () => {
  const { container } = renderChart({
    points: [
      { x: utc("2026-09-28"), y: 70 },
      { x: utc("2026-10-05"), y: 72.5 },
      { x: utc("2026-12-14"), y: 70 },
    ],
  });
  const path = container.querySelector(".chart__line")!.getAttribute("d")!;
  const [a, b, c] = path.split(/[ML]/).slice(1).map((p) => Number(p.split(" ")[0])) as [number, number, number];
  expect(path.match(/[ML]/g)).toHaveLength(3);
  expect((c - b) / (b - a)).toBeCloseTo(10, 0); // ten weeks against one
  expect(ticks(container)).not.toContain("0 kg");
});

test("the axis writes values with format, or with its own shorter one", () => {
  const { container, unmount } = renderChart({ format: (y) => `${y}%`, points: [
    { x: utc("2026-12-01"), y: -2.5 },
    { x: utc("2026-12-08"), y: 19 },
  ] });
  expect(ticks(container)).toEqual(["-10%", "0%", "10%", "20%"]);
  unmount();
  const second = renderChart({ formatAxis: String });
  expect(ticks(second.container)).toEqual(["70", "72", "74", "76"]);
});

test("zero joins the range when asked", () => {
  const { container } = renderChart({ zero: true });
  expect(ticks(container)).toContain("0 kg");
});

test("levels draw at their height, won or not, instead of round ticks", () => {
  const { container } = renderChart({
    points: [
      { x: utc("2026-12-02"), y: 20 },
      { x: utc("2026-12-09"), y: 25 },
    ],
    levels: [
      { y: 20, label: "20 kg", won: true },
      { y: 25, label: "25 kg", won: false },
    ],
  });
  expect(container.querySelectorAll(".chart__tick")).toHaveLength(0);
  const levels = [...container.querySelectorAll(".chart__level")];
  expect(levels.map((l) => l.textContent)).toEqual(["20 kg", "25 kg"]);
  expect(levels.map((l) => l.querySelectorAll(".chart__won").length)).toEqual([1, 0]);
  expect(levels.every((l) => l.querySelector("image"))).toBe(true);
  // The line starts at 20 and ends at 25, so its ends lie on the two grid lines.
  const ys = container.querySelector(".chart__line")!.getAttribute("d")!.match(/ [\d.]+/g)!.map(Number);
  const grid = levels.map((l) => Number(l.querySelector("line")!.getAttribute("y1")));
  expect(ys[0]).toBeCloseTo(grid[0]!, 0);
  expect(ys[1]).toBeCloseTo(grid[1]!, 0);
  expect(chart()).toHaveAccessibleName(/Plates won: 20 kg\. Not yet: 25 kg\.$/);
});

test("200 points at 350 px keep the dates on the axis few and apart", () => {
  stubChartSize(350);
  const many = Array.from({ length: 200 }, (_, i) => ({
    x: new Date(Date.UTC(2025, 0, 1 + i * 3)),
    y: 50 + (i % 17),
  }));
  const { container } = renderChart({ points: many });
  expect(container.querySelector("svg.chart__svg")).toHaveAttribute("width", "350");
  expect(dates(container).length).toBeLessThanOrEqual(6);
  expect(dates(container)).toEqual(["1 Jan 2025", "21 Aug 2026"]);
});

// ---- Reading values.

test("arrow keys, Home and End move the marker and announce the point", async () => {
  const user = userEvent.setup();
  const { container } = renderChart();
  await user.tab();
  expect(chart()).toHaveFocus();
  // Focus starts on the newest point.
  expect(live(container)).toHaveTextContent("9 December: 75 kg, personal best");
  const at = () => container.querySelector(".chart__crosshair")!.getAttribute("x1");
  const newest = at();
  await user.keyboard("{ArrowLeft}");
  expect(live(container)).toHaveTextContent(/^2 December: 72.5 kg$/);
  expect(at()).not.toBe(newest);
  await user.keyboard("{Home}");
  expect(live(container)).toHaveTextContent("18 November: 70 kg");
  await user.keyboard("{ArrowLeft}{ArrowRight}");
  expect(tooltip()).toHaveTextContent("72.5 kg");
  expect(tooltip()).toHaveTextContent("25 November");
  expect(tooltip()).toHaveTextContent("Personal best");
  await user.keyboard("{End}{ArrowRight}");
  expect(live(container)).toHaveTextContent("9 December: 75 kg, personal best");
});

test("a shortcut with Alt or Cmd stays the browser's", async () => {
  const { container } = renderChart();
  fireEvent.focus(chart());
  const before = live(container).textContent;
  fireEvent.keyDown(chart(), { key: "ArrowLeft", metaKey: true });
  fireEvent.keyDown(chart(), { key: "ArrowLeft", altKey: true });
  expect(live(container).textContent).toBe(before);
});

test("Escape hides the value and goes no further", async () => {
  const user = userEvent.setup();
  const outer = vi.fn();
  document.addEventListener("keydown", outer);
  renderChart();
  await user.tab();
  outer.mockClear();
  await user.keyboard("{Escape}");
  hidden();
  expect(outer).not.toHaveBeenCalled(); // a sheet around the chart stays open
  await user.keyboard("{Escape}");
  expect(outer).toHaveBeenCalledTimes(1);
  document.removeEventListener("keydown", outer);
});

test("the pointer shows the nearest point; leaving hides it", () => {
  renderChart();
  fireEvent.pointerMove(chart(), { clientX: 50, pointerType: "mouse" });
  expect(tooltip()).toHaveTextContent("18 November");
  fireEvent.pointerMove(chart(), { clientX: 630, pointerType: "mouse" });
  expect(tooltip()).toHaveTextContent("9 December");
  fireEvent.pointerLeave(chart(), { pointerType: "mouse" });
  hidden();
});

test("a tap shows a value that stays after the finger lifts; a tap elsewhere hides it", () => {
  renderChart();
  fireEvent.pointerDown(chart(), { clientX: 50, pointerType: "touch" });
  fireEvent.pointerUp(chart(), { clientX: 50, pointerType: "touch" });
  fireEvent.pointerLeave(chart(), { pointerType: "touch" });
  expect(tooltip()).toHaveTextContent("70 kg");
  fireEvent.pointerDown(document.body, { pointerType: "touch" });
  hidden();
});

test("the focus that follows a tap does not move the value to the newest", () => {
  renderChart();
  fireEvent.pointerDown(chart(), { clientX: 50, pointerType: "touch" });
  fireEvent.focus(chart());
  expect(tooltip()).toHaveTextContent("18 November");
});

test("the label at the point is hidden from screen readers, which hear the announcement", () => {
  renderChart();
  fireEvent.focus(chart());
  expect(tooltip()).toHaveAttribute("aria-hidden", "true");
});

test.each(["ArrowLeft", "ArrowRight"])("after Escape %s starts again at the newest value", async (key) => {
  const user = userEvent.setup();
  renderChart();
  await user.tab();
  await user.keyboard("{Home}{Escape}");
  await user.keyboard(`{${key}}`);
  expect(tooltip()).toHaveTextContent("9 December");
});

test("a finger that starts to scroll the page leaves no value behind", () => {
  renderChart();
  fireEvent.pointerDown(chart(), { clientX: 50, pointerType: "touch" });
  fireEvent.pointerCancel(chart(), { pointerType: "touch" });
  hidden();
});

test("blur hides the value", () => {
  renderChart();
  fireEvent.focus(chart());
  expect(tooltip()).toBeInTheDocument();
  fireEvent.blur(chart());
  hidden();
});

test("two workouts on one day: the pointer reads the nearer one", () => {
  const day = utc("2026-12-09");
  renderChart({ points: [{ x: day, y: 50 }, { x: day, y: 70 }] });
  fireEvent.pointerMove(chart(), { clientX: 300, clientY: 0, pointerType: "mouse" });
  expect(tooltip()).toHaveTextContent("70 kg");
  fireEvent.pointerMove(chart(), { clientX: 300, clientY: 200, pointerType: "mouse" });
  expect(tooltip()).toHaveTextContent("50 kg");
});

test("fewer points than before, with a value shown, does not break", async () => {
  const user = userEvent.setup();
  const { rerender } = renderChart();
  await user.tab();
  rerender(<LineChart title="Barbell squat, heaviest set" points={points.slice(0, 2)} format={kg} />);
  hidden();
  expect(chart()).toBeInTheDocument();
  // And with all of them back, the value let go of does not return.
  rerender(<LineChart title="Barbell squat, heaviest set" points={points} format={kg} />);
  hidden();
});

test("a label takes the place of the date", async () => {
  const user = userEvent.setup();
  const { container } = renderChart({ points: points.map((p, i) => ({ ...p, label: `Week ${i + 1}` })) });
  await user.tab();
  expect(live(container)).toHaveTextContent("Week 4: 75 kg, personal best");
  expect(tooltip()).toHaveTextContent("Week 4");
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  expect(screen.getByRole("rowheader", { name: "Week 4" })).toBeInTheDocument();
});

test("points in two years say the year everywhere", async () => {
  const user = userEvent.setup();
  const { container } = renderChart({ points: [{ x: utc("2025-12-09"), y: 60 }, ...points] });
  await user.tab();
  expect(live(container)).toHaveTextContent("9 December 2026: 75 kg");
  expect(tooltip()).toHaveTextContent("9 December 2026");
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  expect(screen.getByRole("rowheader", { name: "9 December 2025" })).toBeInTheDocument();
});

// ---- The table.

test("the table holds the same numbers, newest first", async () => {
  const user = userEvent.setup();
  renderChart();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  const table = screen.getByRole("table", { name: "Barbell squat, heaviest set" });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows.map((r) => r.textContent)).toEqual([
    "9 December75 kgPersonal best",
    "2 December72.5 kg",
    "25 November72.5 kgPersonal best",
    "18 November70 kg",
  ]);
});

test("without a personal best the table has no empty column", async () => {
  const user = userEvent.setup();
  renderChart({ points: points.map(({ x, y }) => ({ x, y })) });
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Date", "Value"]);
});
