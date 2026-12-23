import { act, render, screen } from "@testing-library/react";

import { threeDays } from "../../test/planServer";
import { neighbourOf, useFocusSoon } from "./weekFocus";

test("the row to go on to: the next in the workout, else the one before, else none", () => {
  const plan = threeDays();
  expect(neighbourOf(plan, "i-squat")).toBe("i-bench");
  expect(neighbourOf(plan, "i-bench")).toBe("i-press"); // in the next section
  expect(neighbourOf(plan, "i-press")).toBe("i-bench"); // never into another day
  plan.workouts![0]!.sections = [plan.workouts![0]!.sections![1]!];
  expect(neighbourOf(plan, "i-press")).toBeNull();
  expect(neighbourOf(plan, "gone")).toBeNull();
});

test("the focus waits for a row to come, unless the user goes elsewhere first", () => {
  let focusSoon!: ReturnType<typeof useFocusSoon>;
  function Rows({ row }: { row: boolean }) {
    focusSoon = useFocusSoon();
    return (
      <>
        <button>Here</button>
        <button>Elsewhere</button>
        {row && <button>Row</button>}
      </>
    );
  }
  const button = (name: string) => screen.queryByRole("button", { name });
  const { rerender } = render(<Rows row={false} />);
  button("Here")!.focus();
  act(() => focusSoon(() => button("Row")));
  expect(button("Here")).toHaveFocus();
  rerender(<Rows row />);
  expect(button("Row")).toHaveFocus();

  rerender(<Rows row={false} />);
  button("Here")!.focus();
  act(() => focusSoon(() => button("Row")));
  button("Elsewhere")!.focus();
  rerender(<Rows row />);
  expect(button("Elsewhere")).toHaveFocus();
});
