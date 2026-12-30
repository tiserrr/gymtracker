// The Rest screen (spec §4.2, pictures rest-*): what is always there, the reward that plays once
// per rest, pain only with consent, Edit, and the sound switch. Invented lifts and figures.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import type { components } from "../../api/schema";
import { Notices } from "../../components/Notices";
import { clearNotices } from "../../lib/notices";
import { play } from "../../lib/sound/player";
import { readSounds } from "../../lib/sound/settings";
import { renderScreen } from "../../test/render";
import {
  exerciseItem,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import { RestField } from "./RestField";
import type { UiEvent } from "./AllSets";
import {
  createWorkout,
  currentStep,
  type PreparedWorkout,
  reduce,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

vi.mock("../../lib/sound/player", () => ({ play: vi.fn(), unlock: vi.fn() }));

type PreparedItem = components["schemas"]["PreparedItem"];

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
const MIN = 60_000;
const RDL = "romanian_deadlift";
const TOTALS = { workouts: 40, sets: 700, volume_kg: "5000.000" };

/**
 * Romanian deadlift, 24 sets of 75 × 8 with 90 s rests: started at 62.5 kg, best 75 kg, so the
 * next plate is 80 kg, 5 kg to go.
 */
function rdl(item: Partial<PreparedItem> = {}): PreparedWorkout {
  const sets = Array.from({ length: 24 }, (_, i) => repsSet(`p${i + 1}`, 90));
  return prepared(
    [exerciseItem("i-rdl", RDL, sets)],
    [
      preparedItem("i-rdl", RDL, "Romanian deadlift", {
        marks: {
          start_kg: "62.500",
          left_kg: "75.000",
          right_kg: "75.000",
          reps: null,
          seconds: null,
          meters: null,
          sessions: 3,
        },
        suggestion: { reason: "same_more_reps", sets: sets.map(() => ({ kg: "75.000", reps: 8 })) },
        ...item,
      }),
    ],
    { totals: TOTALS, prediction: { total_s: 2520, by_item: { "i-rdl": 2520 }, by_section: {} } },
  );
}

/** `count` sets logged as prefilled, the last with `last` typed in; its rest is running. */
function resting(count = 8, last?: { kg: string; reps: number }): WorkoutState {
  let state = reduce(
    createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: rdl() }),
    { type: "START" },
    T0,
  );
  for (let i = 1; i <= count; i++) {
    const at = T0 + i * MIN;
    if (i === count && last) {
      state = reduce(state, { type: "ADJUST", field: "kg", value: last.kg }, at);
      state = reduce(state, { type: "ADJUST", field: "reps", value: last.reps }, at);
    }
    state = reduce(state, { type: "SET_DONE", setId: `set-${i}` }, at);
    if (i < count) state = reduce(state, { type: "REST_SKIP" }, at + 30_000);
  }
  return state;
}

/** The rest screen fed by the real reducer, as the workout screen does; Lift is a marker. */
function Harness(props: {
  initial: WorkoutState;
  healthConsent: boolean;
  events: UiEvent[];
  remainingS: number;
}) {
  const [state, setState] = useState(props.initial);
  const step = currentStep(state);
  if (state.phase !== "rest" || !step) return <p>Lift marker</p>;
  return (
    <>
    <RestField
      state={state}
      next={step}
      units="kg"
      healthConsent={props.healthConsent}
      remainingS={props.remainingS}
      onEvent={(event) => {
        props.events.push(event);
        const sent = event.type === "ADD_SET" ? { ...event, setKey: "extra" } : event;
        setState((now) => reduce(now, sent as WorkoutEvent, T0 + 30 * MIN));
      }}
    />
    <Notices />
    </>
  );
}

async function renderRest(state: WorkoutState, healthConsent = false, remainingS = 72) {
  const events: UiEvent[] = [];
  const view = renderScreen(
    <Harness initial={state} healthConsent={healthConsent} events={events} remainingS={remainingS} />,
  );
  await screen.findByRole("heading", { level: 1, name: "Rest" });
  return { ...view, events };
}

const shown = (events: UiEvent[]) => events.filter((e) => e.type === "REWARD_SHOWN");

beforeEach(() => {
  vi.mocked(play).mockClear();
  localStorage.clear();
});

afterEach(() => clearNotices());

test("always there: leave, minutes left, clock, time bar, then, the set just logged, +30 sec, Skip rest, sound", async () => {
  const { container } = await renderRest(resting());

  expect(screen.getByRole("link", { name: "Leave workout" })).toBeVisible();
  expect(screen.getByText(/^\d+ min left$/)).toBeVisible();
  expect(screen.getByText("1:12")).toBeVisible();
  // The time bar: 72 of 90 seconds left.
  expect(container.querySelector<HTMLElement>(".rest__bar i")!.style.transform).toBe("scaleX(0.8)");
  expect(screen.getByText("Then 75 kg × 8")).toBeVisible();
  expect(screen.getByText("75 kg × 8")).toBeVisible();
  expect(screen.getByText("Set 8 of 24")).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
  expect(screen.getByRole("button", { name: "+30 sec" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Skip rest" })).toBeVisible();
  expect(screen.getByRole("switch", { name: "Sound" })).toBeChecked();
  // One primary per screen; Rest has none (spec §2.4).
  expect(container.querySelectorAll(".button--primary")).toHaveLength(0);
});

test("+30 sec and Skip rest are one tap each", async () => {
  const user = userEvent.setup();
  const { events } = await renderRest(resting());

  await user.click(screen.getByRole("button", { name: "+30 sec" }));
  await user.click(screen.getByRole("button", { name: "Skip rest" }));

  expect(events.filter((e) => e.type !== "REWARD_SHOWN")).toEqual([
    { type: "REST_ADD_30" },
    { type: "REST_SKIP" },
  ]);
  expect(screen.getByText("Lift marker")).toBeInTheDocument();
});

test("a normal set: the ring grows towards the next plate, and no win sound", async () => {
  await renderRest(resting());

  expect(screen.getByText("5 kg to your 80 kg plate")).toBeVisible();
  expect(screen.getByRole("img", { name: "Next plate 80 kg, 5 kg to go" })).toBeVisible();
  expect(play).not.toHaveBeenCalled();
});

test("a won plate: it is shown and named, and the win sound plays", async () => {
  await renderRest(resting(8, { kg: "80.000", reps: 6 }));

  expect(screen.getByText("80 kg is yours")).toBeVisible();
  expect(screen.getByRole("img", { name: "Romanian deadlift, 80 kg plate, won" })).toBeVisible();
  expect(screen.getByText("80 kg × 6")).toBeVisible();
  expect(play).toHaveBeenCalledExactlyOnceWith("win");
});

test("the reward plays once per rest: the ring and a block land, and an edit does not play it again", async () => {
  const user = userEvent.setup();
  const { container, events } = await renderRest(resting(8, { kg: "80.000", reps: 6 }));

  expect(container.querySelector(".plate__ring--landing")).toBeInTheDocument();
  expect(container.querySelectorAll(".wall__block--landing")).toHaveLength(1);
  expect(shown(events)).toEqual([{ type: "REWARD_SHOWN", setId: "set-8" }]);

  await user.click(screen.getByRole("button", { name: "Edit" }));
  const sheet = screen.getByRole("dialog", { name: "Edit set" });
  await user.click(within(sheet).getByRole("button", { name: "More reps" }));
  await user.click(within(sheet).getByRole("button", { name: "Save" }));

  expect(screen.getByText("80 kg × 7")).toBeVisible();
  expect(play).toHaveBeenCalledTimes(1);
  expect(shown(events)).toHaveLength(1);
});

test("after a reload the reward is not played again; what it won still shows", async () => {
  const state = resting(8, { kg: "80.000", reps: 6 });
  const reloaded = reduce(state, { type: "REWARD_SHOWN", setId: "set-8" }, T0 + 9 * MIN);
  const { container, events } = await renderRest(reloaded);

  expect(screen.getByText("80 kg is yours")).toBeVisible();
  expect(play).not.toHaveBeenCalled();
  expect(shown(events)).toEqual([]);
  expect(container.querySelector(".plate__ring--landing")).not.toBeInTheDocument();
  expect(container.querySelector(".wall__block--landing")).not.toBeInTheDocument();
});

test("Skip rest works while the reward plays", async () => {
  const user = userEvent.setup();
  const { container, events } = await renderRest(resting(8, { kg: "80.000", reps: 6 }));
  expect(container.querySelector(".plate__ring--landing")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Skip rest" }));

  expect(events.at(-1)).toEqual({ type: "REST_SKIP" });
  expect(screen.getByText("Lift marker")).toBeInTheDocument();
});

test("Edit opens the set just logged, and Save changes it", async () => {
  const user = userEvent.setup();
  const { events } = await renderRest(resting());

  await user.click(screen.getByRole("button", { name: "Edit" }));
  const sheet = screen.getByRole("dialog", { name: "Edit set" });
  expect(within(sheet).getByLabelText("weight")).toHaveValue("75");
  expect(within(sheet).getByLabelText("reps")).toHaveValue("8");
  await user.click(within(sheet).getByRole("button", { name: "Fewer reps" }));
  await user.click(within(sheet).getByRole("button", { name: "Save" }));

  expect(events.at(-1)).toEqual({
    type: "SET_EDIT",
    setId: "set-8",
    values: { kg: "75.000", reps: 7, duration_s: null, distance_m: null },
  });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByText("75 kg × 7")).toBeVisible();
});

test("Edit shows seconds beside reps for a set that has both", async () => {
  const user = userEvent.setup();
  const state = resting();
  const set = state.sets["set-8"]!;
  const timed = { ...state, sets: { ...state.sets, "set-8": { ...set, duration_s: 30 } } };
  await renderRest(timed);

  await user.click(screen.getByRole("button", { name: "Edit" }));
  const sheet = screen.getByRole("dialog", { name: "Edit set" });
  expect(within(sheet).getByLabelText("reps")).toHaveValue("8");
  expect(within(sheet).getByLabelText("seconds")).toHaveValue("30");
});

test("Remove set in Edit takes the set out with a toast and Undo; the rest goes on", async () => {
  const user = userEvent.setup();
  const { events } = await renderRest(resting());

  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(
    within(screen.getByRole("dialog", { name: "Edit set" })).getByRole("button", {
      name: "Remove set",
    }),
  );

  expect(events.at(-1)).toEqual({ type: "SET_REMOVE", setId: "set-8" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: "Rest" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  expect(screen.getByText("Set removed")).toBeVisible();
  // The Edit button went with the set: the focus waits on the screen's title.
  expect(screen.getByRole("heading", { level: 1, name: "Rest" })).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(events.at(-1)).toEqual({ type: "SET_RESTORE", setId: "set-8" });
  expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
});

test("without health consent there is no pain row", async () => {
  await renderRest(resting(), false);

  expect(screen.queryByText(/Pain/)).not.toBeInTheDocument();
});

test("with consent, pain for the set just logged: 0 to 10, and it can be cleared", async () => {
  const user = userEvent.setup();
  const { events } = await renderRest(resting(), true);

  await user.click(screen.getByRole("button", { name: "Pain optional" }));
  await user.click(
    within(screen.getByRole("dialog", { name: "Pain" })).getByRole("button", { name: "2" }),
  );
  expect(events.at(-1)).toEqual({ type: "SET_PAIN", setId: "set-8", value: 2 });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Pain 2" }));
  const sheet = screen.getByRole("dialog", { name: "Pain" });
  expect(within(sheet).getByRole("button", { name: "2" })).toHaveAttribute("aria-pressed", "true");
  await user.click(within(sheet).getByRole("button", { name: "Clear" }));

  expect(events.at(-1)).toEqual({ type: "SET_PAIN", setId: "set-8", value: null });
  expect(screen.getByRole("button", { name: "Pain optional" })).toBeVisible();
});

test("the sound switch mutes every sound, and the device keeps the choice", async () => {
  const user = userEvent.setup();
  await renderRest(resting());
  const sound = screen.getByRole("switch", { name: "Sound" });

  await user.click(sound);
  expect(sound).not.toBeChecked();
  expect(readSounds().muted).toBe(true);

  await user.click(sound);
  expect(sound).toBeChecked();
  expect(readSounds().muted).toBe(false);
});

test("opened after its rest has ended (a reload when waking late), the reward stays silent", async () => {
  // The app closed before the reward was remembered; the phone wakes after the rest's end.
  const { container, events } = await renderRest(resting(8, { kg: "80.000", reps: 6 }), false, 0);

  expect(play).not.toHaveBeenCalled();
  expect(shown(events)).toEqual([]);
  expect(container.querySelector(".plate__ring--landing")).not.toBeInTheDocument();
});

// ---- One more set after the last (picture rest-one-more-phone)

/** The rest after the last of `count` logged sets of this workout. */
function restingIn(workout: PreparedWorkout, count: number): WorkoutState {
  let state = reduce(
    createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: workout }),
    { type: "START" },
    T0,
  );
  for (let i = 1; i <= count; i++) {
    state = reduce(state, { type: "REST_SKIP" }, T0 + i * MIN - 1);
    state = reduce(state, { type: "SET_DONE", setId: `set-${i}` }, T0 + i * MIN);
  }
  return state;
}

const curl = exerciseItem("i-curl", "curl", [repsSet("c1", 60)]);

test("after an exercise's last set: One more set, for the exercise just done; gone once tapped", async () => {
  const user = userEvent.setup();
  const bench = exerciseItem("i-bench", "bench_press", [repsSet("p1", 90)]);
  const workout = prepared(
    [bench, curl],
    [preparedItem("i-bench", "bench_press", "Bench press"), preparedItem("i-curl", "curl", "Curl")],
  );
  const { events } = await renderRest(restingIn(workout, 1));
  expect(screen.getByText(/^Then Curl/)).toBeVisible();

  const row = screen.getByText("Last set done").closest<HTMLElement>(".rest__row")!;
  expect(within(row).getByText("Bench press")).toBeVisible();
  const button = within(row).getByRole("button", { name: "One more set" });
  act(() => {
    button.click();
    button.click();
  });

  // One tap, one set; the rest goes on, the set comes next, and the focus has a place.
  expect(events.filter((e) => e.type === "ADD_SET")).toEqual([
    { type: "ADD_SET", blockId: "i-bench" },
  ]);
  expect(screen.queryByText("Last set done")).not.toBeInTheDocument();
  expect(screen.getByText("Then 50 kg × 8")).toBeVisible();
  expect(screen.getByText("1:12")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "Rest" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Skip rest" }));
});

test("after a superset's last round: One more round, with the names of those that did it", async () => {
  const { unmount } = await renderRest(restingIn(supersetWorkout(1, { after: [curl] }), 2));
  expect(screen.getByRole("button", { name: "One more round" })).toBeVisible();
  expect(screen.getByText("Last set done")).toBeVisible();
  expect(screen.getByText("Face pull + Lateral raise")).toBeVisible();
  unmount();
});

test("while sets of the exercise are left there is no One more set", async () => {
  await renderRest(resting());
  expect(screen.queryByText("Last set done")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /One more/ })).not.toBeInTheDocument();
});
