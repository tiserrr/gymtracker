// The plan's week on the desktop (spec §7, picture week-desktop): library, days, one exercise.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { json } from "../../test/render";
import { showWeek, threeDays } from "../../test/planServer";
import { todayAnswer } from "../../test/todayFixtures";
import { findItem } from "./ops";

const day = (name: string) => screen.getByRole("region", { name });
const details = () => screen.getByRole("complementary", { name: "Details" });
const names = (where: HTMLElement) =>
  [...where.querySelectorAll(".week-item__name")].map((name) => name.textContent);

test("today's workout is offered to start, and its first exercise is selected", async () => {
  await showWeek({ wide: true });
  expect(await screen.findByRole("button", { name: "Start Day B" })).toBeVisible();
  expect(within(details()).getByRole("heading", { name: "Romanian deadlift" })).toBeVisible();
  expect(within(day("Day A")).getByText("Monday, done. 58 min")).toBeVisible();
  for (const name of ["Add workout", "Plan settings"]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }
  expect(screen.getByRole("link", { name: "History" })).toBeVisible();
});

test("a workout going on is resumed instead", async () => {
  await showWeek({
    wide: true,
    answers: {
      "GET /api/v1/today": () =>
        json(todayAnswer({ active_session_id: "00000000-0000-4000-8000-000000000201" })),
    },
  });
  expect(await screen.findByRole("button", { name: "Resume" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Start Day/ })).not.toBeInTheDocument();
});

test("a plan not followed offers no start", async () => {
  await showWeek({ wide: true, followed: false });
  await screen.findByRole("heading", { name: "Exercises" });
  expect(screen.queryByRole("button", { name: /^Start Day|^Resume/ })).not.toBeInTheDocument();
});

test("a value opens its stepper in place, one at a time, with the focus in and back", async () => {
  const user = userEvent.setup();
  const { server } = await showWeek({ wide: true });
  await screen.findByRole("button", { name: "Start Day B" });
  const reps = within(details()).getByRole("button", { name: "Reps 8 to 10" });
  await user.click(reps);
  expect(within(details()).getByRole("textbox", { name: "Lowest reps" })).toHaveFocus();
  await user.click(within(details()).getByRole("button", { name: "Highest reps, more" }));
  await waitFor(() =>
    expect(within(details()).getByRole("button", { name: "Reps 8 to 11" })).toBeVisible(),
  );
  await user.click(within(details()).getByRole("button", { name: "Sets 2" }));
  expect(within(details()).queryByRole("textbox", { name: "Lowest reps" })).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(within(details()).queryByRole("textbox")).not.toBeInTheDocument();
  expect(within(details()).getByRole("button", { name: "Sets 2" })).toHaveFocus();
  expect(findItem(server.document, "i-rdl")).toBeDefined();
});

test("the selected row has the arrows, and the exercise no Move up", async () => {
  const user = userEvent.setup();
  await showWeek({ wide: true });
  await screen.findByRole("button", { name: "Start Day B" });
  expect(screen.getAllByRole("button", { name: /^Move / })).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Move Romanian deadlift down" }));
  await waitFor(() =>
    expect(names(day("Day B"))).toEqual(["Face pull + Lateral raise", "Romanian deadlift", "Side plank"]),
  );
  expect(screen.getByRole("button", { name: "Move Romanian deadlift down" })).toHaveFocus();
  expect(within(details()).queryByRole("button", { name: /Move/ })).not.toBeInTheDocument();
});

test("the keyboard still moves, removes and walks the week", async () => {
  const user = userEvent.setup();
  await showWeek({ wide: true });
  await screen.findByRole("button", { name: "Start Day B" });
  const button = (name: RegExp) => screen.getByRole("button", { name });
  button(/^Romanian deadlift/).focus();
  await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
  await waitFor(() => expect(names(day("Day B"))[1]).toBe("Romanian deadlift"));
  expect(button(/^Romanian deadlift/)).toHaveFocus();
  await user.keyboard("{ArrowLeft}");
  await waitFor(() => expect(button(/^Bench press/)).toHaveFocus());
  await user.keyboard("{Delete}");
  await waitFor(() => expect(names(day("Day A"))).toEqual(["Barbell squat", "Leg press"]));
  await waitFor(() => expect(button(/^Leg press/)).toHaveFocus());
});

test("Add exercise under a day sends the library there", async () => {
  const user = userEvent.setup();
  await showWeek({ wide: true });
  await screen.findByRole("button", { name: "Start Day B" });
  await user.click(within(day("Day C")).getByRole("button", { name: "Add exercise" }));
  expect(screen.getByRole("searchbox", { name: "Search exercises" })).toHaveFocus();
  await user.click(await screen.findByRole("button", { name: "Add Leg press to Day C" }));
  await waitFor(() => expect(names(day("Day C"))).toEqual(["Leg press"]));
  await waitFor(() =>
    expect(within(details()).getByRole("heading", { name: "Leg press" })).toBeVisible(),
  );
});

test("a workout's settings open from its heading", async () => {
  const user = userEvent.setup();
  await showWeek({ wide: true });
  await user.click(within(day("Day A")).getByRole("button", { name: "Day A" }));
  const dialog = screen.getByRole("dialog", { name: "Day A" });
  expect(within(dialog).getByRole("textbox", { name: "Workout name" })).toBeVisible();
});

test("splitting a superset selects its first exercise", async () => {
  const user = userEvent.setup();
  await showWeek({ wide: true, document: threeDays() });
  await user.click(screen.getByRole("button", { name: /^Face pull \+ Lateral raise/ }));
  await user.click(within(details()).getByRole("button", { name: "Split superset" }));
  await waitFor(() =>
    expect(within(details()).getByRole("heading", { name: "Face pull" })).toBeVisible(),
  );
  expect(names(day("Day B"))).toEqual(["Romanian deadlift", "Face pull", "Lateral raise", "Side plank"]);
});
