import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Icon } from "./Icon";
import { Menu } from "./Menu";

function setup(checked?: "a" | "b") {
  const onA = vi.fn();
  const onB = vi.fn();
  const onC = vi.fn();
  render(
    <>
      <Menu
        label="Sort by"
        trigger="Sort"
        items={[
          { label: "Name", onSelect: onA, checked: checked === undefined ? undefined : checked === "a" },
          { label: "Last done", onSelect: onB, checked: checked === undefined ? undefined : checked === "b" },
          { label: "Muscle", onSelect: onC },
        ]}
      />
      <button type="button">Elsewhere</button>
    </>,
  );
  return { user: userEvent.setup(), onA, onB, onC };
}

test("closed, it is a button that says it opens a menu", () => {
  setup();
  const trigger = screen.getByRole("button", { name: "Sort" });
  expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

test("Enter opens it on the first item and the arrows move round", async () => {
  const { user } = setup();
  screen.getByRole("button", { name: "Sort" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("menu", { name: "Sort by" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sort" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("menuitem", { name: "Name" })).toHaveFocus();

  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Last done" })).toHaveFocus();
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Name" })).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(screen.getByRole("menuitem", { name: "Muscle" })).toHaveFocus();
  await user.keyboard("{Home}");
  expect(screen.getByRole("menuitem", { name: "Name" })).toHaveFocus();
  await user.keyboard("{End}");
  expect(screen.getByRole("menuitem", { name: "Muscle" })).toHaveFocus();
});

test("ArrowDown on the button opens it too", async () => {
  const { user } = setup();
  screen.getByRole("button", { name: "Sort" }).focus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Name" })).toHaveFocus();
});

test("Escape closes it and returns the focus to the button", async () => {
  const { user, onA } = setup();
  await user.click(screen.getByRole("button", { name: "Sort" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sort" })).toHaveFocus();
  expect(onA).not.toHaveBeenCalled();
});

test("choosing an item runs it, closes the menu and returns the focus", async () => {
  const { user, onB } = setup();
  await user.click(screen.getByRole("button", { name: "Sort" }));
  await user.keyboard("{ArrowDown}{Enter}");
  expect(onB).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sort" })).toHaveFocus();
});

test("a click on an item chooses it", async () => {
  const { user, onC } = setup();
  await user.click(screen.getByRole("button", { name: "Sort" }));
  await user.click(screen.getByRole("menuitem", { name: "Muscle" }));
  expect(onC).toHaveBeenCalledOnce();
});

test("a click elsewhere or Tab closes it", async () => {
  const { user } = setup();
  await user.click(screen.getByRole("button", { name: "Sort" }));
  await user.click(screen.getByRole("button", { name: "Elsewhere" }));
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Sort" }));
  await user.tab();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

test("a second click on the button closes it", async () => {
  const { user } = setup();
  await user.click(screen.getByRole("button", { name: "Sort" }));
  await user.click(screen.getByRole("button", { name: "Sort" }));
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

test("items with a checked state are a choice of one, ticked", async () => {
  const { user } = setup("b");
  await user.click(screen.getByRole("button", { name: "Sort" }));
  expect(screen.getByRole("menuitemradio", { name: "Last done" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(screen.getByRole("menuitemradio", { name: "Name" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  // Opens on the chosen one.
  expect(screen.getByRole("menuitemradio", { name: "Last done" })).toHaveFocus();
});

test("a trigger drawn as an icon is named by the label", () => {
  render(<Menu label="More" trigger={<Icon name="chevron-down" />} items={[]} />);
  expect(screen.getByRole("button", { name: "More" })).toBeInTheDocument();
});

test("a menu at the bottom of a panel opens above its button", async () => {
  const user = userEvent.setup();
  render(<Menu label="Copy to a workout" trigger="Copy to…" above items={[{ label: "Day B", onSelect: vi.fn() }]} />);
  await user.click(screen.getByRole("button", { name: "Copy to…" }));
  expect(screen.getByRole("menu")).toHaveClass("menu__list--above");
});

test("two items may read the same", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const user = userEvent.setup();
  const nothing = () => {};
  render(
    <Menu
      label="Copy to"
      trigger="Copy"
      items={[
        { label: "Day A", onSelect: nothing },
        { label: "Day A", onSelect: nothing },
      ]}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Copy" }));
  expect(screen.getAllByRole("menuitem", { name: "Day A" })).toHaveLength(2);
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});
