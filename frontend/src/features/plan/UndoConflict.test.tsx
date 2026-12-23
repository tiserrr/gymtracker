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

test("Undo anyway calls only_this", async () => {
  const { onChoose } = setup();
  await userEvent.click(screen.getByRole("button", { name: "Undo anyway" }));
  expect(onChoose).toHaveBeenCalledWith("only_this");
});

test("Restore the plan as it was calls restore_before", async () => {
  const { onChoose } = setup();
  await userEvent.click(screen.getByRole("button", { name: "Restore the plan as it was" }));
  expect(onChoose).toHaveBeenCalledWith("restore_before");
});

test("Escape cancels", async () => {
  const { onCancel, onChoose } = setup();
  await userEvent.keyboard("{Escape}");
  expect(onCancel).toHaveBeenCalled();
  expect(onChoose).not.toHaveBeenCalled();
});

test("each button says what it does, and Cancel changes nothing", async () => {
  const { onCancel } = setup();
  expect(screen.getByRole("button", { name: "Undo anyway" })).toHaveAccessibleDescription(/later edits stay/);
  expect(screen.getByRole("button", { name: "Restore the plan as it was" })).toHaveAccessibleDescription(
    /later edits go too/,
  );
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(cancel).toHaveAccessibleDescription("Nothing changes.");
  await userEvent.click(cancel);
  expect(onCancel).toHaveBeenCalled();
});
