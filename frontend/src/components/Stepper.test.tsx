import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Stepper } from "./Stepper";

function Harness({ start = 135 }: { start?: number }) {
  const [value, setValue] = useState(start);
  return <Stepper label="weight" unit="lb" value={value} step={5} onChange={setValue} />;
}

test("the buttons move by one step and the typed value is kept exactly", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const input = screen.getByLabelText("weight");

  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(input).toHaveValue("140");
  await user.click(screen.getByRole("button", { name: "Less weight" }));
  await user.click(screen.getByRole("button", { name: "Less weight" }));
  expect(input).toHaveValue("130");

  await user.clear(input);
  await user.type(input, "137.5{Enter}");
  expect(input).toHaveValue("137.5");
});

test("never goes below zero", async () => {
  const user = userEvent.setup();
  render(<Harness start={0} />);

  expect(screen.getByRole("button", { name: "Less weight" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "More weight" }));
  expect(screen.getByLabelText("weight")).toHaveValue("5");
});
