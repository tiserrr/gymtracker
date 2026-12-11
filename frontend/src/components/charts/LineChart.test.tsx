import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { type ChartPoint, LineChart } from "./LineChart";

const kg = (y: number) => `${y} kg`;

const points: ChartPoint[] = [
  { x: new Date(Date.UTC(2026, 8, 30)), y: 50 },
  { x: new Date(Date.UTC(2026, 9, 7)), y: 52.5, record: true },
  { x: new Date(Date.UTC(2026, 9, 14)), y: 52.5 },
  { x: new Date(Date.UTC(2026, 9, 21)), y: 55, record: true },
];

function renderChart(data = points) {
  return render(
    <LineChart title="Barbell Squat, heaviest set" points={data} yLabel="Heaviest set (kg)" format={kg} />,
  );
}

test("is an image named by its title and what it shows", () => {
  renderChart();
  const chart = screen.getByRole("img");
  expect(chart).toHaveAccessibleName(/^Barbell Squat, heaviest set/);
  expect(chart.getAttribute("aria-label")).toContain("50 kg");
  expect(chart.getAttribute("aria-label")).toContain("55 kg");
});

test("marks personal records with the record class", () => {
  const { container } = renderChart();
  expect(container.querySelectorAll("circle.record")).toHaveLength(2);
  expect(container.querySelectorAll("circle.chart__point")).toHaveLength(4);
});

test("arrow keys move the tooltip across the points", async () => {
  const user = userEvent.setup();
  renderChart();
  await user.tab();
  expect(screen.getByRole("img")).toHaveFocus();
  const tooltip = () => screen.getByTestId("chart-tooltip");
  // Focus starts on the newest point.
  expect(tooltip()).toHaveTextContent("55 kg");
  expect(tooltip()).toHaveTextContent("Oct 21, 2026");
  await user.keyboard("{ArrowLeft}");
  expect(tooltip()).toHaveTextContent("52.5 kg");
  expect(tooltip()).toHaveTextContent("Oct 14, 2026");
  await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  expect(tooltip()).toHaveTextContent("Sep 30, 2026");
  await user.keyboard("{ArrowRight}");
  expect(tooltip()).toHaveTextContent("Oct 7, 2026");
  expect(tooltip()).toHaveTextContent("Personal record");
});

test("the tooltip leaves with the pointer and the focus", () => {
  renderChart();
  const chart = screen.getByRole("img");
  fireEvent.focus(chart);
  expect(screen.getByTestId("chart-tooltip")).toBeInTheDocument();
  fireEvent.blur(chart);
  expect(screen.queryByTestId("chart-tooltip")).not.toBeInTheDocument();
});

test("shows the same data as a table on request", async () => {
  const user = userEvent.setup();
  renderChart();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  const table = screen.getByRole("table", { name: "Barbell Squat, heaviest set" });
  expect(table).toHaveTextContent("Heaviest set (kg)");
  expect(screen.getAllByRole("row")).toHaveLength(5); // header + 4 points
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show as chart" }));
  expect(screen.getByRole("img")).toBeInTheDocument();
});

test("with no points says so instead of drawing", () => {
  renderChart([]);
  expect(screen.getByText("No sessions yet")).toBeInTheDocument();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Show as table" })).not.toBeInTheDocument();
});

/** Every coordinate the chart drew, as numbers. */
function coordinates(container: HTMLElement): number[] {
  const circles = [...container.querySelectorAll("circle.chart__point")];
  const lines = [...container.querySelectorAll("line")];
  return [
    ...circles.flatMap((c) => [c.getAttribute("cx"), c.getAttribute("cy")]),
    ...lines.flatMap((l) => [l.getAttribute("x1"), l.getAttribute("y1"), l.getAttribute("y2")]),
  ].map(Number);
}

test("a single point draws in the middle without dividing by zero", () => {
  const { container } = renderChart([{ x: new Date(Date.UTC(2026, 9, 7)), y: 40 }]);
  const values = coordinates(container);
  expect(values.length).toBeGreaterThan(2);
  expect(values.every(Number.isFinite)).toBe(true);
  expect(container.querySelector("path.chart__line")!.getAttribute("d")).not.toMatch(/NaN|Infinity/);
});

test("a flat series (the same value every session) draws a level line inside the grid", () => {
  const flat = [7, 14, 21, 28].map((day) => ({ x: new Date(Date.UTC(2026, 9, day)), y: 60 }));
  const { container } = renderChart(flat);
  expect(coordinates(container).every(Number.isFinite)).toBe(true);
  const ys = [...container.querySelectorAll("circle.chart__point")].map((c) => c.getAttribute("cy"));
  expect(new Set(ys).size).toBe(1); // level
  const xs = [...container.querySelectorAll("circle.chart__point")].map((c) => Number(c.getAttribute("cx")));
  expect(new Set(xs).size).toBe(4); // spread along the dates
  // The grid has a band around the value, so 60 sits between its lowest and highest tick.
  const ticks = [...container.querySelectorAll("text.chart__tick")]
    .map((t) => Number(t.textContent))
    .filter((n) => !Number.isNaN(n));
  expect(Math.min(...ticks)).toBeLessThan(60);
  expect(Math.max(...ticks)).toBeGreaterThan(60);
});
