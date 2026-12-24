// Changing a logged set's figures (spec §4.3, pictures allsets-*): the set's own fields, Save and
// Remove set. Independent of the workout, so a past workout can use it too. Invented data.
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SetEditor } from "./SetEditor";

const none = { kg: null, reps: null, duration_s: null, distance_m: null };

function renderEditor(set: Parameters<typeof SetEditor>[0]["set"], units: "kg" | "lb" = "kg") {
  const onSave = vi.fn();
  const onRemove = vi.fn();
  render(<SetEditor set={set} units={units} stepKg={2.5} onSave={onSave} onRemove={onRemove} />);
  return { onSave, onRemove };
}

test("a weighted set changes its weight and reps, and Save sends them", async () => {
  const user = userEvent.setup();
  const { onSave } = renderEditor({ ...none, kg: "70.000", reps: 8, measure: "weight_reps" });

  await user.click(screen.getByRole("button", { name: "More weight" }));
  await user.click(screen.getByRole("button", { name: "Fewer reps" }));
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(onSave).toHaveBeenCalledWith(
    { kg: "72.500", reps: 7, duration_s: null, distance_m: null },
    { kg: "72.500", reps: 7 },
  );
});

test("in pounds the weight shows in pounds; left alone it is saved exactly as it came", async () => {
  const user = userEvent.setup();
  const { onSave } = renderEditor({ ...none, kg: "45.359", reps: 5, measure: "weight_reps" }, "lb");

  expect(screen.getByLabelText("weight")).toHaveValue("100");
  await user.click(screen.getByRole("button", { name: "Save" }));
  // Unchanged, the weight is sent back exactly as it came: no rounding through pounds.
  expect(onSave.mock.calls[0]![0].kg).toBe("45.359");
});

test("a timed set shows seconds", () => {
  renderEditor({ ...none, duration_s: 40, measure: "time" });
  expect(screen.getByLabelText("seconds")).toHaveValue("40");
  expect(screen.queryByLabelText("weight")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("reps")).not.toBeInTheDocument();
});

test("a distance set shows metres", () => {
  renderEditor({ ...none, distance_m: 500, measure: "distance" });
  expect(screen.getByLabelText("metres")).toHaveValue("500");
});

test("seconds stay beside reps when a set has both", () => {
  renderEditor({ ...none, reps: 10, duration_s: 30, measure: "reps" });
  expect(screen.getByLabelText("reps")).toHaveValue("10");
  expect(screen.getByLabelText("seconds")).toHaveValue("30");
});

test("Remove set asks the caller to remove it", async () => {
  const user = userEvent.setup();
  const { onRemove, onSave } = renderEditor({ ...none, kg: "70.000", reps: 8, measure: "weight_reps" });

  await user.click(screen.getByRole("button", { name: "Remove set" }));
  expect(onRemove).toHaveBeenCalledTimes(1);
  expect(onSave).not.toHaveBeenCalled();
});

test("Save and Remove set each act once, also when tapped twice", () => {
  const { onSave, onRemove } = renderEditor({ ...none, kg: "70.000", reps: 8, measure: "weight_reps" });
  const save = screen.getByRole("button", { name: "Save" });
  act(() => {
    save.click();
    save.click();
  });
  expect(onSave).toHaveBeenCalledTimes(1);

  // A save already sent: Remove does nothing more either (the editor is closing).
  const remove = screen.getByRole("button", { name: "Remove set" });
  act(() => remove.click());
  expect(onRemove).not.toHaveBeenCalled();
});

test("Remove set acts once, also when tapped twice", () => {
  const { onRemove } = renderEditor({ ...none, kg: "70.000", reps: 8, measure: "weight_reps" });
  const remove = screen.getByRole("button", { name: "Remove set" });
  act(() => {
    remove.click();
    remove.click();
  });
  expect(onRemove).toHaveBeenCalledTimes(1);
});

test("opening brings the whole editor into view, moving no more than it must", () => {
  // As Chrome answers: with a promise.
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => Promise.resolve());
  renderEditor({ ...none, kg: "60", reps: 8, measure: "weight_reps" });
  expect(scrolled).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  expect(scrolled.mock.contexts[0]).toContainElement(screen.getByRole("button", { name: "Remove set" }));
  scrolled.mockRestore();
});
