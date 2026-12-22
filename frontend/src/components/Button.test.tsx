import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Button, buttonClass, IconButton } from "./Button";

test("a busy button keeps its name, says it is busy and ignores clicks", async () => {
  const user = userEvent.setup();
  const onClick = vi.fn();
  render(
    <Button busy onClick={onClick}>
      Save
    </Button>,
  );
  const button = screen.getByRole("button", { name: "Save" });
  expect(button).toHaveAttribute("aria-busy", "true");
  // Still focusable and announced, unlike a disabled button.
  expect(button).not.toBeDisabled();
  await user.click(button);
  expect(onClick).not.toHaveBeenCalled();
});

test("a button that is not busy is clicked as usual", async () => {
  const user = userEvent.setup();
  const onClick = vi.fn();
  render(<Button onClick={onClick}>Save</Button>);
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(onClick).toHaveBeenCalledOnce();
  expect(screen.getByRole("button")).not.toHaveAttribute("aria-busy");
});

test("secondary and regular are the defaults, and the class list names each choice", () => {
  expect(buttonClass()).toBe("button button--secondary button--regular");
  expect(buttonClass("primary", "workout", true)).toBe(
    "button button--primary button--workout button--block",
  );
  expect(buttonClass("danger-filled", "small")).toBe("button button--danger-filled button--small");
});

test("an icon button is named by its label and its icon is hidden", () => {
  const { container } = render(<IconButton icon="close" label="Close" size="small" />);
  const button = screen.getByRole("button", { name: "Close" });
  expect(button).toHaveClass("icon-button--small");
  expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});
