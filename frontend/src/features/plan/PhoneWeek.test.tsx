// The plan's week on the phone (spec §7, picture week-phone) and its Edit mode.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { fakeMe, json } from "../../test/render";
import { showWeek, threeDays } from "../../test/planServer";
import { preparedItem } from "../../test/workoutFixtures";
import { applyOps, findItem, move, removeEntity } from "./ops";

const day = (name: string) => screen.getByRole("region", { name });
const names = (where: HTMLElement) =>
  [...where.querySelectorAll(".row__title")].map((title) => title.textContent);
const edit = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Edit" }));

test("every workout one after the other, with its line and rows, and no tabs", async () => {
  await showWeek({
    figures: {
      "w-b": [
        preparedItem("i-rdl", "romanian_deadlift", "Romanian deadlift", {
          suggestion: { reason: "increase", sets: [{ kg: "75.000", reps: 8 }] },
        }),
      ],
    },
  });
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  expect(await within(day("Day A")).findByText("Monday, done. About 58 minutes")).toBeVisible();
  expect(within(day("Day B")).getByText("Wednesday, today. About 58 minutes")).toBeVisible();
  expect(names(day("Day B"))).toEqual(["Romanian deadlift", "Face pull", "Lateral raise", "Side plank"]);
  expect(await within(day("Day B")).findByText("2 × 8–10, 75 kg")).toBeVisible();
  // A superset is listed as Today lists it; Day A's figures failed: the planned weight.
  expect(within(day("Day B")).getByText("Superset with Lateral raise")).toBeVisible();
  expect(within(day("Day A")).getByText("2 × 8–10, 50 kg")).toBeVisible();
  expect(within(day("Day A")).getByRole("heading", { name: "Finisher" })).toBeVisible();
  expect(within(day("Day C")).getByText("Friday")).toBeVisible();
  expect(within(day("Day C")).getByText("Nothing in this workout yet")).toBeVisible();
  expect(screen.getByRole("link", { name: "All plans" })).toHaveAttribute("href", "/plans");
  expect(screen.queryByRole("button", { name: /Start/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a plan not followed says how often it trains and nothing about today", async () => {
  await showWeek({ followed: false });
  expect(screen.getByText("3 workouts a week")).toBeVisible();
  expect(await within(day("Day A")).findByText("Monday. About 58 minutes")).toBeVisible();
});

test("a row opens its sheet without Edit, and closing it returns to the row", async () => {
  const user = userEvent.setup();
  await showWeek();
  const row = within(day("Day B")).getByRole("button", { name: /Romanian deadlift/ });
  await user.click(row);
  const sheet = screen.getByRole("dialog", { name: "Day B" });
  expect(within(sheet).getByRole("heading", { name: "Romanian deadlift" })).toBeVisible();
  await user.click(within(sheet).getByRole("button", { name: "Close" }));
  expect(row).toHaveFocus();
});

test("Edit brings the arrows and what a week needs, Done takes them away", async () => {
  const user = userEvent.setup();
  await showWeek();
  expect(screen.queryByRole("button", { name: /^Move / })).not.toBeInTheDocument();
  await edit(user);
  expect(screen.getAllByRole("button", { name: "Add exercise" })).toHaveLength(3);
  expect(screen.getAllByRole("button", { name: /Workout settings/ })).toHaveLength(3);
  for (const name of ["Add workout", "Plan settings"]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }
  expect(screen.getByRole("link", { name: "History" })).toBeVisible();
  // Two arrows for every row, one pair for the superset.
  expect(within(day("Day B")).getAllByRole("button", { name: /^Move / })).toHaveLength(6);
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("button", { name: /^Move / })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
});

test("an arrow moves the row, which keeps the focus, is marked and says where it went", async () => {
  const user = userEvent.setup();
  const { sent } = await showWeek();
  await edit(user);
  await user.click(screen.getByRole("button", { name: "Move Bench press up" }));
  await waitFor(() => expect(names(day("Day A"))).toEqual(["Bench press", "Barbell squat", "Leg press"]));
  expect(sent[0]).toEqual([move("i-bench", "s-a", 0)]);
  expect(screen.getByText("Bench press is now 1 of 2 in Day A")).toBeInTheDocument();
  const row = day("Day A").querySelector('[data-item-id="i-bench"]')!;
  expect(row).toHaveClass("week-row--moved");
  // At the top its own arrow is off, so the focus goes to the other one.
  expect(screen.getByRole("button", { name: "Move Bench press up" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Move Bench press down" })).toHaveFocus();
  await waitFor(() => expect(row).not.toHaveClass("week-row--moved"), { timeout: 2000 });
});

test("an arrow steps over a superset, moves one whole and crosses into the next section", async () => {
  const user = userEvent.setup();
  await showWeek();
  await edit(user);
  await user.click(screen.getByRole("button", { name: "Move Side plank up" }));
  await waitFor(() =>
    expect(names(day("Day B"))).toEqual(["Romanian deadlift", "Side plank", "Face pull", "Lateral raise"]),
  );
  await user.click(screen.getByRole("button", { name: "Move Face pull + Lateral raise up" }));
  await waitFor(() =>
    expect(names(day("Day B"))).toEqual(["Romanian deadlift", "Face pull", "Lateral raise", "Side plank"]),
  );
  await user.click(screen.getByRole("button", { name: "Move Bench press down" }));
  await waitFor(() =>
    expect(screen.getByText("Bench press is now 1 of 2 in Finisher")).toBeInTheDocument(),
  );
  expect(screen.getByRole("button", { name: "Move Bench press down" })).toHaveFocus();
  // The workout's ends: never into another day.
  expect(screen.getByRole("button", { name: "Move Leg press down" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Move Romanian deadlift up" })).toBeDisabled();
});

test("two quick taps are two moves", async () => {
  const user = userEvent.setup();
  const { sent, server } = await showWeek();
  await edit(user);
  const down = screen.getByRole("button", { name: "Move Barbell squat down" });
  await user.dblClick(down);
  await waitFor(() => expect(sent).toHaveLength(2));
  await waitFor(() => expect(findItem(server.document, "i-squat")!.section.id).toBe("s-f"));
});

test("Remove goes on to the next row, and Undo brings the row back with the focus", async () => {
  const user = userEvent.setup();
  await showWeek();
  await user.click(screen.getByRole("button", { name: /Barbell squat/ }));
  await user.click(screen.getByRole("button", { name: "Remove from Day A" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Bench press/ })).toHaveFocus());
  expect(names(day("Day A"))).toEqual(["Bench press", "Leg press"]);
  const undo = await screen.findByRole("button", { name: "Undo" });
  await waitFor(() => expect(undo).toBeEnabled());
  await user.click(undo);
  await waitFor(() => expect(screen.getByRole("button", { name: /Barbell squat/ })).toHaveFocus());
});

test("a sheet whose exercise is removed on another device closes and says so", async () => {
  const user = userEvent.setup();
  const { server, queryClient } = await showWeek();
  await user.click(screen.getByRole("button", { name: /Bench press/ }));
  server.document = applyOps(server.document, [removeEntity("i-bench")]);
  server.revision += 1;
  await act(async () => queryClient.invalidateQueries({ queryKey: ["plans"] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText("This exercise is no longer in the plan.")).toBeInTheDocument();
});

test("a week opened at a day puts the focus on that day's heading", async () => {
  await showWeek({ day: "w-b" });
  await waitFor(() => expect(screen.getByRole("heading", { name: "Day B" })).toHaveFocus());
});

test("Add exercise adds to that day and goes to the new row", async () => {
  const user = userEvent.setup();
  const { sent } = await showWeek();
  await edit(user);
  await user.click(within(day("Day C")).getByRole("button", { name: "Add exercise" }));
  const sheet = screen.getByRole("dialog", { name: "Add to Day C" });
  await user.click(await within(sheet).findByRole("button", { name: "Add Leg press to Day C" }));
  await waitFor(() =>
    expect(within(day("Day C")).getByRole("button", { name: /^Leg press/ })).toHaveFocus(),
  );
  expect(sent[0]![0]).toMatchObject({ op: "insert", parent_id: "s-c" });
});

test("a change that cannot be saved says so and goes back", async () => {
  const user = userEvent.setup();
  await showWeek({ answers: { [`PATCH /api/v1/plans/00000000-0000-4000-8000-0000000000b1`]: () => Promise.reject(new TypeError("Failed to fetch")) } });
  await edit(user);
  await user.click(screen.getByRole("button", { name: "Move Bench press up" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("no connection");
  expect(names(day("Day A"))).toEqual(["Barbell squat", "Bench press", "Leg press"]);
});

test("an empty plan offers its first workout", async () => {
  const user = userEvent.setup();
  const document = { ...threeDays(), workouts: [] };
  const { sent } = await showWeek({ document }).catch(() => {
    throw new Error("the week did not show");
  });
  await user.click(screen.getByRole("button", { name: "Add workout" }));
  await waitFor(() => expect(sent).toHaveLength(1));
});

test("the week's dates are in the user's zone", async () => {
  await showWeek({
    answers: {
      "GET /api/v1/auth/me": () =>
        json({ ...fakeMe, settings: { ...fakeMe.settings, timezone: "Pacific/Auckland" } }),
    },
  });
  expect(screen.getByText(/^Week \d+\. \d+ (\w+ )?to \d+ \w+$/)).toBeVisible();
});

test("Edit keeps the row at the top of the screen where it was", async () => {
  const user = userEvent.setup();
  await showWeek();
  const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  // Edit's buttons push the third row 80 px down; the rows before it are above the screen.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const at = [...document.querySelectorAll("[data-item-id]")].indexOf(this);
    const pushed = screen.queryByRole("button", { name: "Done" }) ? 80 : 0;
    const top = at < 2 ? -200 : 30 + pushed;
    return { top, bottom: top + 60 } as DOMRect;
  });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  expect(scrollBy).toHaveBeenLastCalledWith(0, 80);
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(scrollBy).toHaveBeenLastCalledWith(0, -80);
});
