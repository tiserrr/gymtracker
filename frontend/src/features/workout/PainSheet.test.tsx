// Pain for the set just logged (spec §4.2, picture rest-pain-phone): 0 to 10, the chosen score
// pressed, and a chosen score can be cleared.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PainSheet } from "./PainSheet";

function renderPain(value: number | null) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(<PainSheet value={value} onPick={onPick} onClose={onClose} />);
  return { onPick, onClose };
}

test("asks how much the set hurt, with the scores 0 to 10", () => {
  renderPain(null);

  expect(screen.getByRole("dialog", { name: "Pain" })).toBeVisible();
  expect(screen.getByText("How much did that set hurt?")).toBeVisible();
  expect(screen.getByText("0 is none, 10 is the worst you can imagine.")).toBeVisible();
  const scores = screen.getAllByRole("button", { pressed: false }).map((b) => b.textContent);
  expect(scores).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  // Nothing chosen: nothing to clear.
  expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
});

test("a score is picked with one tap", async () => {
  const user = userEvent.setup();
  const { onPick } = renderPain(null);

  await user.click(screen.getByRole("button", { name: "0" }));

  expect(onPick).toHaveBeenCalledWith(0);
});

test("the chosen score is pressed, and Clear takes it away", async () => {
  const user = userEvent.setup();
  const { onPick } = renderPain(2);

  expect(screen.getByRole("button", { name: "2" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "2" })).toHaveClass("button--primary");
  await user.click(screen.getByRole("button", { name: "Clear" }));

  expect(onPick).toHaveBeenCalledWith(null);
});

test("Close closes without a change", async () => {
  const user = userEvent.setup();
  const { onPick, onClose } = renderPain(2);

  await user.click(screen.getByRole("button", { name: "Close" }));

  expect(onClose).toHaveBeenCalled();
  expect(onPick).not.toHaveBeenCalled();
});
