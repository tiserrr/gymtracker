import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Switch } from "./Switch";

function Harness() {
  const [on, setOn] = useState(false);
  return <Switch label="Rest over, next set" hint="A short bell" checked={on} onChange={setOn} />;
}

test("is a switch named by its label and described by its hint", () => {
  render(<Harness />);
  const toggle = screen.getByRole("switch", { name: "Rest over, next set" });
  expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(toggle).toHaveAccessibleDescription("A short bell");
});

test("a click anywhere on the row toggles it", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const toggle = screen.getByRole("switch");
  await user.click(screen.getByText("Rest over, next set"));
  expect(toggle).toHaveAttribute("aria-checked", "true");
  await user.click(screen.getByText("A short bell"));
  expect(toggle).toHaveAttribute("aria-checked", "false");
});

test("Space toggles it from the keyboard", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.tab();
  await user.keyboard(" ");
  expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
});
