import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ChartFrame } from "./ChartFrame";

function renderFrame() {
  return render(
    <ChartFrame
      title="Tonnes each week"
      columns={["Week", "Tonnes"]}
      rows={[
        ["14 Dec", 7.7],
        ["7 Dec", 16.8],
      ]}
    >
      <p>The drawing</p>
    </ChartFrame>,
  );
}

test("the title is the accessible name, not a visible heading", () => {
  renderFrame();
  expect(screen.getByRole("figure", { name: "Tonnes each week" })).toBeInTheDocument();
  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  expect(screen.queryByText("Tonnes each week")).not.toBeInTheDocument();
});

test("the switch swaps the drawing for a table and back, and keeps the focus", async () => {
  const user = userEvent.setup();
  renderFrame();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  expect(screen.queryByText("The drawing")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show as chart" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("The drawing")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show as table" })).toHaveFocus();
});

test("the table has the title as its caption and the rows in the order given", async () => {
  const user = userEvent.setup();
  renderFrame();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  const table = screen.getByRole("table", { name: "Tonnes each week" });
  expect(within(table).getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Week", "Tonnes"]);
  expect(within(table).getAllByRole("row").map((r) => r.textContent)).toEqual([
    "WeekTonnes",
    "14 Dec7.7",
    "7 Dec16.8",
  ]);
  expect(within(table).getByRole("rowheader", { name: "14 Dec" })).toBeInTheDocument();
});

test("a long table can be scrolled with the keyboard", async () => {
  const user = userEvent.setup();
  renderFrame();
  await user.click(screen.getByRole("button", { name: "Show as table" }));
  expect(screen.getByRole("region", { name: "Tonnes each week" })).toHaveAttribute("tabindex", "0");
});
