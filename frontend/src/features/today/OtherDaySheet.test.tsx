import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Today } from "../../api/queries";
import { OtherDaySheet } from "./OtherDaySheet";

type WeekWorkout = Today["week"][number];

// Wednesday 16 December 2026: Day A done on Monday, Day B is today's, Day C on Friday, and
// Day D was Tuesday's and still waits.
const week: WeekWorkout[] = [
  {
    workout_id: "a",
    name: "Day A",
    weekday: 0,
    predicted_s: 3720,
    state: "done",
    done_on: "2026-12-14",
  },
  { workout_id: "d", name: "Day D", weekday: 1, predicted_s: 1800, state: "waiting", done_on: null },
  { workout_id: "b", name: "Day B", weekday: 2, predicted_s: 3480, state: "today", done_on: null },
  { workout_id: "c", name: "Day C", weekday: 4, predicted_s: 2640, state: "upcoming", done_on: null },
  { workout_id: "e", name: "Stretch", weekday: null, predicted_s: 60, state: "open", done_on: null },
];

function renderSheet(onStart = vi.fn(), onClose = vi.fn()) {
  render(
    <OtherDaySheet
      week={week}
      current="b"
      locale="en"
      busy={false}
      onStart={onStart}
      onClose={onClose}
    />,
  );
  return { onStart, onClose };
}

test("lists every workout of the plan with where it stands this week", () => {
  renderSheet();

  const dialog = screen.getByRole("dialog", { name: "Other day" });
  const rows = within(dialog).getAllByRole("button", { name: /Day|Stretch/ });
  expect(rows.map((row) => row.textContent)).toEqual([
    "Day BToday, 58 minutes",
    "Day DWaiting, 30 minutes",
    "Day CFriday, 44 minutes",
    "Stretch1 minute",
    "Day ADone on Monday. Do it again, 62 minutes",
  ]);
});

test("the workout on Today has a tick", () => {
  renderSheet();

  const current = screen.getByRole("button", { name: /Day B/ });
  expect(current).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("button", { name: /Day C/ })).not.toHaveAttribute("aria-current");
});

test("choosing one starts it", async () => {
  const user = userEvent.setup();
  const { onStart } = renderSheet();

  await user.click(screen.getByRole("button", { name: /Day A/ }));

  expect(onStart).toHaveBeenCalledWith("a");
});

test("Close closes it", async () => {
  const user = userEvent.setup();
  const { onClose, onStart } = renderSheet();

  await user.click(screen.getByRole("button", { name: "Close" }));

  expect(onClose).toHaveBeenCalled();
  expect(onStart).not.toHaveBeenCalled();
});
