import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Segmented } from "./Segmented";

const OPTIONS = [
  { value: "kg", label: "kg" },
  { value: "lb", label: "lb" },
  { value: "st", label: "st" },
] as const;

function Harness({ scroll }: { scroll?: boolean }) {
  const [value, setValue] = useState<"kg" | "lb" | "st">("kg");
  return (
    <Segmented
      label="Weights in"
      options={[...OPTIONS]}
      value={value}
      onChange={setValue}
      scroll={scroll}
    />
  );
}

test("is a radio group named by its label, with the value checked", () => {
  render(<Harness />);
  const group = screen.getByRole("radiogroup", { name: "Weights in" });
  expect(group).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "kg" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("radio", { name: "lb" })).toHaveAttribute("aria-checked", "false");
});

test("only the checked choice is in the tab order and the arrow keys move the choice", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.tab();
  expect(screen.getByRole("radio", { name: "kg" })).toHaveFocus();

  await user.keyboard("{ArrowRight}");
  const lb = screen.getByRole("radio", { name: "lb" });
  expect(lb).toHaveFocus();
  expect(lb).toHaveAttribute("aria-checked", "true");
  expect(lb).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("radio", { name: "kg" })).toHaveAttribute("tabindex", "-1");

  await user.keyboard("{ArrowDown}{ArrowDown}");
  // Past the last choice it goes round to the first.
  expect(screen.getByRole("radio", { name: "kg" })).toHaveAttribute("aria-checked", "true");
  await user.keyboard("{ArrowLeft}");
  expect(screen.getByRole("radio", { name: "st" })).toHaveFocus();
  await user.keyboard("{ArrowUp}{Home}");
  expect(screen.getByRole("radio", { name: "kg" })).toHaveAttribute("aria-checked", "true");
  await user.keyboard("{End}");
  expect(screen.getByRole("radio", { name: "st" })).toHaveAttribute("aria-checked", "true");
});

test("a click chooses", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("radio", { name: "st" }));
  expect(screen.getByRole("radio", { name: "st" })).toHaveAttribute("aria-checked", "true");
});

test("as a strip it scrolls sideways", () => {
  render(<Harness scroll />);
  expect(screen.getByRole("radiogroup")).toHaveClass("segments--scroll");
});

test("a strip scrolls sideways to its chosen segment", async () => {
  const user = userEvent.setup();
  // jsdom lays nothing out: the strip is 100 wide, each segment 50, one after another.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const at = this.parentElement?.getAttribute("role") === "radiogroup"
      ? [...this.parentElement.children].indexOf(this)
      : -1;
    return (at === -1 ? { left: 0, width: 100 } : { left: at * 50, width: 50 }) as DOMRect;
  });
  render(<Harness scroll />);
  await user.click(screen.getByRole("radio", { name: "st" }));
  expect(screen.getByRole("radiogroup").scrollLeft).toBeGreaterThan(0);
  vi.restoreAllMocks();
});
