import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { UndoConflict } from "./UndoConflict";

function setup() {
  const onChoose = vi.fn();
  const onCancel = vi.fn();
  render(
    <UndoConflict
      conflicts={["Bench press on Friday", "Friday"]}
      onChoose={onChoose}
      onCancel={onCancel}
    />,
  );
  return { onChoose, onCancel };
}

test("explains what was changed again later", () => {
  setup();
  expect(screen.getByRole("alertdialog", { name: /changed again later/ })).toBeVisible();
  expect(screen.getByText("Bench press on Friday")).toBeVisible();
});

test("Undo, keep newer edits calls only_this", async () => {
  const { onChoose } = setup();
  await userEvent.click(screen.getByRole("button", { name: "Undo, keep newer edits" }));
  expect(onChoose).toHaveBeenCalledWith("only_this");
});

test("Restore plan as it was before calls restore_before", async () => {
  const { onChoose } = setup();
  await userEvent.click(screen.getByRole("button", { name: "Restore plan as it was before" }));
  expect(onChoose).toHaveBeenCalledWith("restore_before");
});

test("Escape cancels", async () => {
  const { onCancel, onChoose } = setup();
  await userEvent.keyboard("{Escape}");
  expect(onCancel).toHaveBeenCalled();
  expect(onChoose).not.toHaveBeenCalled();
});
