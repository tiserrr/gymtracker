// All sets (spec §4.3, §8, pictures allsets-*): every exercise with its sets, a logged set fixed
// in place, the changes for the exercise you are on, and Finish workout now. Invented data.
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Notices } from "../../components/Notices";
import { clearNotices } from "../../lib/notices";
import {
  exerciseItem,
  exerciseSummary,
  prepared,
  preparedItem,
  repsSet,
  substitute,
  supersetWorkout,
} from "../../test/workoutFixtures";
import { AllSets, type UiEvent } from "./AllSets";
import { createWorkout, reduce, type WorkoutEvent, type WorkoutState } from "./workoutMachine";

let clock = Date.UTC(2026, 11, 7, 18, 0, 0);
let added = 0;

function lastTime(sets: [string, number][]) {
  return {
    date: "2026-12-07",
    sets: sets.map(([kg, reps], set_index) => ({
      set_index,
      kg,
      reps,
      side: null,
      duration_s: null,
      distance_m: null,
      pain: null,
    })),
  };
}

/** Romanian deadlift (3 sets), shoulder press (2 sets) and a side plank held on each side. */
function threeLifts() {
  return prepared(
    [
      exerciseItem("i-rdl", "romanian_deadlift", [
        repsSet("r1", 120, { weight_kg: "65.000" }),
        repsSet("r2", 120, { weight_kg: "70.000" }),
        repsSet("r3", 120, { weight_kg: "75.000" }),
      ]),
      exerciseItem("i-press", "shoulder_press", [
        repsSet("s1", 90, { weight_kg: "12.000" }),
        repsSet("s2", 90, { weight_kg: "14.000" }),
      ]),
      exerciseItem("i-plank", "side_plank", [
        repsSet("k1", 30, {
          side: "each",
          target: { kind: "time", min_s: 40, max_s: 40 },
          weight_kg: null,
        }),
      ]),
    ],
    [
      preparedItem("i-rdl", "romanian_deadlift", "Romanian deadlift", {
        last: lastTime([
          ["65.000", 8],
          ["70.000", 8],
          ["75.000", 7],
        ]),
        substitutes: [substitute("leg_press", "Leg press")],
      }),
      preparedItem("i-press", "shoulder_press", "Shoulder press", {
        last: lastTime([
          ["12.000", 15],
          ["14.000", 15],
        ]),
      }),
      preparedItem("i-plank", "side_plank", "Side plank", {
        exercise: exerciseSummary("side_plank", "Side plank", "time"),
      }),
    ],
  );
}

/** The screen adds the new ids; so does this harness. */
function withIds(event: UiEvent): WorkoutEvent {
  if (event.type === "SET_DONE") return { type: "SET_DONE", setId: `set-${++added}` };
  if (event.type === "ADD_SET") return { type: "ADD_SET", setKey: `added-${++added}` };
  return event;
}

function apply(state: WorkoutState, ...events: WorkoutEvent[]): WorkoutState {
  return events.reduce((s, event) => reduce(s, event, (clock += 1000)), state);
}

function started(): WorkoutState {
  return apply(
    createWorkout({ sessionId: "s-1", planId: "p-1", prepared: threeLifts() }),
    { type: "START" },
  );
}

/** Logs the sets on screen one after another, skipping each rest. */
function logged(state: WorkoutState, ...ids: string[]): WorkoutState {
  return ids.reduce(
    (s, setId) => apply(s, { type: "SET_DONE", setId }, { type: "REST_SKIP" }),
    state,
  );
}

/** All sets over a workout that really changes, and the app's toasts. */
function Live({
  initial,
  onEvent,
  onSwap,
  onSkip,
}: {
  initial: WorkoutState;
  onEvent: (event: UiEvent) => void;
  onSwap: () => void;
  onSkip: () => void;
}) {
  const [state, setState] = useState(initial);
  return (
    <>
      <AllSets
        state={state}
        units="kg"
        onSwap={onSwap}
        onSkip={onSkip}
        onEvent={(event) => {
          onEvent(event);
          setState((now) => apply(now, withIds(event)));
        }}
      />
      <Notices />
    </>
  );
}

function renderLive(initial: WorkoutState) {
  const onEvent = vi.fn<(event: UiEvent) => void>();
  const onSwap = vi.fn();
  const onSkip = vi.fn();
  render(<Live initial={initial} onEvent={onEvent} onSwap={onSwap} onSkip={onSkip} />);
  return { onEvent, onSwap, onSkip, user: userEvent.setup() };
}

const setsOf = (name: string) =>
  within(screen.getByRole("list", { name: `Sets of ${name}` })).getAllByRole("listitem");

afterEach(() => clearNotices());

test("every exercise with its sets and last time; the current one marked, done ones ticked", () => {
  renderLive(logged(started(), "a"));
  // A heading per exercise is enough: no landmark region for each (they would crowd the list).
  expect(screen.queryByRole("region")).not.toBeInTheDocument();

  const rdl = setsOf("Romanian deadlift");
  expect(rdl).toHaveLength(3);
  expect(rdl[0]).toHaveTextContent("65 × 8");
  expect(rdl[0]).toHaveTextContent("Last time 65 × 8");
  expect(within(rdl[0]!).getByText("done")).toBeInTheDocument();
  expect(rdl[1]).toHaveAttribute("aria-current", "step");
  expect(rdl[1]).toHaveTextContent("70 × 8");
  expect(rdl[1]).toHaveTextContent("Now");
  expect(within(rdl[1]!).queryByText("done")).not.toBeInTheDocument();
  expect(rdl[2]).toHaveTextContent("75 × 7");
  expect(rdl[2]).not.toHaveAttribute("aria-current");

  const press = setsOf("Shoulder press");
  expect(press).toHaveLength(2);
  expect(press[1]).toHaveTextContent("14 × 15");
  expect(press[1]).toHaveTextContent("Last time 14 × 15");
  expect(screen.getByRole("heading", { name: "Side plank" })).toBeInTheDocument();
});

test("a set not logged yet does not open", () => {
  renderLive(logged(started(), "a"));
  for (const row of setsOf("Romanian deadlift").slice(1)) {
    expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  }
});

test("a logged set opens in place; Save changes its figures", async () => {
  const { onEvent, user } = renderLive(logged(started(), "a"));
  const row = () => setsOf("Romanian deadlift")[0]!;

  await user.click(within(row()).getByRole("button", { name: /65 × 8/ }));
  expect(within(row()).getByRole("button", { name: /65 × 8/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(within(row()).getByText("Editing")).toBeInTheDocument();
  await user.click(within(row()).getByRole("button", { name: "More weight" }));
  await user.click(within(row()).getByRole("button", { name: "Save" }));

  expect(onEvent).toHaveBeenCalledWith({
    type: "SET_EDIT",
    setId: "a",
    values: { kg: "67.500", reps: 8, duration_s: null, distance_m: null },
  });
  expect(row()).toHaveTextContent("67.5 × 8");
  expect(within(row()).queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  expect(within(row()).getByRole("button", { name: /67.5 × 8/ })).toHaveFocus();
});

test("Remove set shows a toast; the set is the next to do; Undo puts it back", async () => {
  const { onEvent, user } = renderLive(logged(started(), "a"));
  const row = () => setsOf("Romanian deadlift")[0]!;

  await user.click(within(row()).getByRole("button", { name: /65 × 8/ }));
  await user.click(within(row()).getByRole("button", { name: "Remove set" }));

  expect(onEvent).toHaveBeenCalledWith({ type: "SET_REMOVE", setId: "a" });
  expect(screen.getByText("Set removed")).toBeInTheDocument();
  expect(row()).toHaveAttribute("aria-current", "step");
  expect(row()).toHaveTextContent("Now");
  expect(within(row()).queryByRole("button")).not.toBeInTheDocument();

  expect(row().querySelector(".allsets__row")).toHaveFocus(); // the row, waiting as the next set

  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "SET_RESTORE", setId: "a" });
  expect(within(row()).getByText("done")).toBeInTheDocument();
  // Back in the list where it was: the focus is on the set again, not lost with the toast.
  expect(within(row()).getByRole("button", { name: /65 × 8/ })).toHaveFocus();
  expect(screen.queryByText("Set removed")).not.toBeInTheDocument();
});

test("a timed set shows seconds, each side its own row, and the two sides share a number", async () => {
  const { onEvent, user } = renderLive(logged(started(), "a", "b", "c", "d", "e", "f"));

  const plank = setsOf("Side plank");
  expect(plank).toHaveLength(2);
  expect(plank[0]).toHaveTextContent("40 s, right");
  expect(plank[1]).toHaveTextContent("40 s, left");
  expect(within(plank[0]!).getByText("1")).toBeInTheDocument();
  expect(within(plank[1]!).getByText("1")).toBeInTheDocument();

  await user.click(within(plank[0]!).getByRole("button", { name: /40 s, right/ }));
  const seconds = within(setsOf("Side plank")[0]!).getByLabelText("seconds");
  expect(seconds).toHaveValue("40");
  await user.click(within(setsOf("Side plank")[0]!).getByRole("button", { name: "More seconds" }));
  await user.click(within(setsOf("Side plank")[0]!).getByRole("button", { name: "Save" }));
  expect(onEvent).toHaveBeenCalledWith({
    type: "SET_EDIT",
    setId: "f",
    values: { kg: null, reps: null, duration_s: 45, distance_m: null },
  });
});

test("a note goes to the last set of the exercise named above", async () => {
  const { onEvent, user } = renderLive(logged(started(), "a", "b"));

  const change = screen.getByRole("group", { name: "Change Romanian deadlift" });
  await user.click(within(change).getByRole("button", { name: "Add a note to the last set" }));
  await user.type(within(change).getByLabelText("Note on the last set"), "Grip slipped");
  await user.click(within(change).getByRole("button", { name: "Save note" }));

  expect(onEvent).toHaveBeenCalledWith({ type: "SET_NOTE", setId: "b", note: "Grip slipped" });
  expect(within(change).queryByLabelText("Note on the last set")).not.toBeInTheDocument();
  expect(within(change).getByRole("button", { name: "Add a note to the last set" })).toHaveFocus();
  // The note shows on its set's row, quietly.
  expect(within(setsOf("Romanian deadlift")[1]!).getByText("Grip slipped")).toHaveClass(
    "allsets__note-text",
  );
});

test("Cancel leaves the note as it was and keeps the sheet open", async () => {
  const { onEvent, user } = renderLive(logged(started(), "a"));
  const change = screen.getByRole("group", { name: "Change Romanian deadlift" });

  await user.click(within(change).getByRole("button", { name: "Add a note to the last set" }));
  await user.type(within(change).getByLabelText("Note on the last set"), "Never mind");
  await user.click(within(change).getByRole("button", { name: "Cancel" }));

  expect(onEvent).not.toHaveBeenCalled();
  expect(within(change).queryByLabelText("Note on the last set")).not.toBeInTheDocument();
  expect(within(change).getByRole("button", { name: "Add a note to the last set" })).toHaveFocus();
});

test("with no set of the exercise logged, there is no last set to note", () => {
  renderLive(started());
  const change = screen.getByRole("group", { name: "Change Romanian deadlift" });
  expect(within(change).getByRole("button", { name: "Add a note to the last set" })).toBeDisabled();
});

test("Skip exercise is the screen's to do; a skipped one says so, with Bring back", async () => {
  const { onEvent, onSkip, user } = renderLive(
    apply(logged(started(), "a"), { type: "SKIP_ITEM", itemId: "i-rdl" }),
  );

  const change = screen.getByRole("group", { name: "Change Shoulder press" });
  await user.click(within(change).getByRole("button", { name: "Skip exercise" }));
  // The sheet closes and the toast shows over the workout, so the screen does it.
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(onEvent).not.toHaveBeenCalled();

  const skipped = screen
    .getByRole("heading", { name: "Romanian deadlift" })
    .closest<HTMLElement>(".allsets__member")!;
  expect(within(skipped).getByText("Skipped")).toBeInTheDocument();
  expect(skipped).toHaveClass("allsets__member--skipped");
  await user.click(within(skipped).getByRole("button", { name: "Bring back" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "UNSKIP_ITEM", itemId: "i-rdl" });
  expect(screen.getByRole("group", { name: "Change Romanian deadlift" })).toBeInTheDocument();
});

test("each skipped member of a superset has its own Bring back", async () => {
  const state = apply(
    createWorkout({ sessionId: "s-2", planId: "p-1", prepared: supersetWorkout() }),
    { type: "START" },
    { type: "SKIP_ITEM", itemId: "m-a" },
    { type: "SKIP_ITEM", itemId: "m-b" },
  );
  const { onEvent, user } = renderLive(state);
  const member = (name: string) =>
    within(screen.getByRole("heading", { name }).closest<HTMLElement>(".allsets__member")!);

  await user.click(member("Lateral raise").getByRole("button", { name: "Bring back" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "UNSKIP_ITEM", itemId: "m-b" });
  expect(member("Lateral raise").queryByText("Skipped")).not.toBeInTheDocument();
  expect(member("Face pull").getByText("Skipped")).toBeInTheDocument();
});

test("Do this exercise later moves it after the next; once a set is logged it is off", async () => {
  const { onEvent, user } = renderLive(started());

  await user.click(screen.getByRole("button", { name: "Do this exercise later" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "MOVE_ITEM", itemId: "i-rdl", toIndex: 1 });
  const names = screen
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent)
    .filter((name) => !name!.startsWith("Change"));
  expect(names).toEqual(["Shoulder press", "Romanian deadlift", "Side plank"]);
  expect(screen.getByRole("group", { name: "Change Shoulder press" })).toBeInTheDocument();
});

test("Do this exercise later is off once the exercise has a logged set", () => {
  renderLive(logged(started(), "a"));
  expect(screen.getByRole("button", { name: "Do this exercise later" })).toBeDisabled();
});

test("Add a set and Remove the last set change the exercise named above", async () => {
  const { onEvent, user } = renderLive(logged(started(), "a"));

  await user.click(screen.getByRole("button", { name: "Add a set" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "ADD_SET" });
  expect(setsOf("Romanian deadlift")).toHaveLength(4);

  await user.click(screen.getByRole("button", { name: "Remove the last set" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "REMOVE_SET" });
  expect(setsOf("Romanian deadlift")).toHaveLength(3);
});

test("Remove the last set is off when that set is logged", () => {
  // All three logged, then the first removed: it is the next to do, the last stays logged.
  renderLive(apply(logged(started(), "a", "b", "c"), { type: "SET_REMOVE", setId: "a" }));
  expect(screen.getByRole("group", { name: "Change Romanian deadlift" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove the last set" })).toBeDisabled();
});

test("Swap exercise opens the swap", async () => {
  const { onSwap, user } = renderLive(started());
  await user.click(screen.getByRole("button", { name: "Swap exercise" }));
  expect(onSwap).toHaveBeenCalledTimes(1);
});

test("each change acts once, also when tapped twice before the screen is drawn again", () => {
  const onEvent = vi.fn();
  const onSwap = vi.fn();
  const onSkip = vi.fn();
  render(
    <AllSets state={started()} units="kg" onEvent={onEvent} onSwap={onSwap} onSkip={onSkip} />,
  );

  for (const name of [
    "Swap exercise",
    "Skip exercise",
    "Do this exercise later",
    "Add a set",
    "Remove the last set",
  ]) {
    const button = screen.getByRole("button", { name });
    act(() => {
      button.click();
      button.click();
    });
  }
  expect(onSwap).toHaveBeenCalledTimes(1);
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(onEvent.mock.calls.map(([event]) => (event as UiEvent).type)).toEqual([
    "MOVE_ITEM",
    "ADD_SET",
    "REMOVE_SET",
  ]);
});

test("Bring back acts once", () => {
  const onEvent = vi.fn();
  const skipped = apply(started(), { type: "SKIP_ITEM", itemId: "i-press" });
  render(<AllSets state={skipped} units="kg" onEvent={onEvent} onSwap={vi.fn()} onSkip={vi.fn()} />);

  const button = screen.getByRole("button", { name: "Bring back" });
  act(() => {
    button.click();
    button.click();
  });
  expect(onEvent).toHaveBeenCalledTimes(1);
  expect(onEvent).toHaveBeenCalledWith({ type: "UNSKIP_ITEM", itemId: "i-press" });
});

test("after finishing only Add a set and the note are left, for the last exercise", async () => {
  const finished = logged(started(), "a", "b", "c", "d", "e", "f", "g");
  expect(finished.status).toBe("finished");
  const { onEvent, user } = renderLive(finished);

  const change = screen.getByRole("group", { name: "Change Side plank" });
  expect(
    within(change)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Add a set", "Add a note to the last set"]);
  expect(screen.queryByRole("button", { name: "Finish workout now" })).not.toBeInTheDocument();

  // Adding a set reopens the workout, on the exercise named above.
  await user.click(within(change).getByRole("button", { name: "Add a set" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "ADD_SET" });
  const plank = setsOf("Side plank");
  expect(plank).toHaveLength(4);
  expect(within(plank[2]!).getByText("2")).toBeInTheDocument();
  expect(plank[2]).toHaveAttribute("aria-current", "step");
  expect(screen.getByRole("button", { name: "Finish workout now" })).toBeInTheDocument();
});

test("Finish workout now asks first when sets are open", async () => {
  const { onEvent, user } = renderLive(logged(started(), "a"));

  await user.click(screen.getByRole("button", { name: "Finish workout now" }));
  expect(screen.getByText("Finish now? Sets not logged yet are marked skipped.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Keep going" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Keep going" }));
  expect(onEvent).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Finish workout now" })).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Finish workout now" }));
  await user.click(screen.getByRole("button", { name: "Finish" }));
  expect(onEvent).toHaveBeenCalledWith({ type: "FINISH" });
});

test("with nothing logged the workout has nothing to change: no change group, no finish", () => {
  const empty = apply(started(), { type: "FINISH" });
  expect(empty.phase).toBe("empty");
  render(<AllSets state={empty} units="kg" onEvent={vi.fn()} onSwap={vi.fn()} onSkip={vi.fn()} />);
  expect(screen.queryByRole("group")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Finish workout now" })).not.toBeInTheDocument();
});

test("in a superset the changes are named after the exercise on screen, and its last set", async () => {
  const state = logged(
    apply(createWorkout({ sessionId: "s-2", planId: "p-1", prepared: supersetWorkout(2) }), {
      type: "START",
    }),
    "a1",
  );
  renderLive(state);

  const change = screen.getByRole("group", { name: "Change Lateral raise" });
  // The set just logged was face pull's: this exercise has none to note yet.
  expect(within(change).getByRole("button", { name: "Add a note to the last set" })).toBeDisabled();
  expect(setsOf("Face pull")).toHaveLength(2);
  expect(setsOf("Lateral raise")).toHaveLength(2);
});
