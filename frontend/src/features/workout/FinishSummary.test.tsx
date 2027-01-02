// Finish (spec §4.4, pictures finish-*): worked out on the phone, also without signal, then
// replaced by the server's summary when it has the workout. "Nothing logged yet" when no set
// counts. Invented lifts, figures, dates and ids.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { ME_KEY } from "../../api/client";
import type { components } from "../../api/schema";
import { clearNotices } from "../../lib/notices";
import { play } from "../../lib/sound/player";
import { loadSession } from "../../offline/queue";
import { rememberUser } from "../../offline/db";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { taken } from "../../test/syncServer";
import {
  exerciseItem,
  prepared,
  preparedItem,
  repsSet,
  supersetWorkout,
} from "../../test/workoutFixtures";
import type { UiEvent } from "./AllSets";
import { FinishSummary, NothingLogged } from "./FinishSummary";
import {
  createWorkout,
  MAX_WORKOUT_S,
  type PreparedWorkout,
  reduce,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";
import { saveChange } from "./workoutStore";

vi.mock("../../lib/sound/player", () => ({ play: vi.fn(), unlock: vi.fn() }));

// What happens on this phone right after Done has read that everything was sent, set per test.
const afterCheck = vi.hoisted(() => ({ run: null as (() => Promise<void>) | null }));
vi.mock("../../offline/queue", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../offline/queue")>();
  return {
    ...real,
    hasUnsynced: async (sessionId: string) => {
      const unsynced = await real.hasUnsynced(sessionId);
      await afterCheck.run?.();
      return unsynced;
    },
  };
});

type PreparedItem = components["schemas"]["PreparedItem"];
type Stack = components["schemas"]["Stack"];
type SessionSummary = components["schemas"]["SessionSummary"];

const MIN = 60_000;
const RDL = "romanian_deadlift";

/** Five earlier workouts, oldest first, as the prepared workout carries them. */
const STACKS: Stack[] = [3, 4, 5, 2, 4].map((count, i) => ({
  session_id: `00000000-0000-4000-8000-00000000010${i}`,
  date: `2026-12-0${i + 1}`,
  workout_name: i % 2 ? "Day A" : "Day C",
  blocks: Array.from({ length: count }, (_, b) => b === 0 && i === 1),
}));

function lastSession(sets: [string, number][]): PreparedItem["last"] {
  return {
    date: "2026-12-04",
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

const rdlMarks = (best: string) => ({
  start_kg: "62.500",
  left_kg: best,
  right_kg: best,
  reps: null,
  seconds: null,
  meters: null,
  sessions: 3,
});

/**
 * Day B: Romanian deadlift (3 sets; last time 75 × 7 at best) and face pull (2 sets; last time
 * 20 × 13). 40 workouts and 710 sets before it.
 */
function dayB(
  options: { rdlBest?: string; rdlSets?: number; totals?: PreparedWorkout["totals"] } = {},
): PreparedWorkout {
  const rdlSets = options.rdlSets ?? 3;
  const made = prepared(
    [
      exerciseItem(
        "i-rdl",
        RDL,
        Array.from({ length: rdlSets }, (_, i) => repsSet(`p${i}`, 90)),
      ),
      exerciseItem("i-fp", "face_pull", [repsSet("q1", 60), repsSet("q2", 60)]),
    ],
    [
      preparedItem("i-rdl", RDL, "Romanian deadlift", {
        marks: rdlMarks(options.rdlBest ?? "75.000"),
        last: lastSession([["75.000", 7], ["70.000", 8], ["70.000", 8]]),
      }),
      preparedItem("i-fp", "face_pull", "Face pull", {
        last: lastSession([["20.000", 13], ["20.000", 13]]),
      }),
    ],
    {
      session_template: {
        plan_revision_id: "00000000-0000-4000-8000-0000000000aa",
        workout: {
          id: "w-b",
          name: "Day B",
          notes: "",
          weekday: 2,
          sections: [
            {
              id: "s-main",
              name: "Main",
              items: [
                exerciseItem(
                  "i-rdl",
                  RDL,
                  Array.from({ length: rdlSets }, (_, i) => repsSet(`p${i}`, 90)),
                ),
                exerciseItem("i-fp", "face_pull", [repsSet("q1", 60), repsSet("q2", 60)]),
              ],
            },
          ],
        },
      },
      stacks: STACKS,
    },
  );
  const totals = { workouts: 40, sets: 710, volume_kg: "5000.000" };
  return { ...made, totals: options.totals === undefined ? totals : options.totals };
}

type Lifted = [string, number];

/**
 * A workout started 56 minutes ago (or `lengthMs` ago) whose sets are logged one after another;
 * the last set ends it now. `change` runs once it has started (a skip, an added set).
 */
function finished(
  workout: PreparedWorkout,
  sets: Lifted[],
  { lengthMs = 56 * MIN, change }: { lengthMs?: number; change?: (s: WorkoutState, at: number) => WorkoutState } = {},
): WorkoutState {
  const end = Date.now();
  const start = end - lengthMs;
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-9", planId: "plan-1", prepared: workout });
  state = reduce(state, { type: "START" }, start);
  if (change) state = change(state, start);
  sets.forEach(([kg, reps], i) => {
    const at = i === sets.length - 1 ? end : start + (i + 1) * 1000;
    state = reduce(state, { type: "REST_SKIP" }, at);
    state = reduce(state, { type: "ADJUST", field: "kg", value: kg }, at);
    state = reduce(state, { type: "ADJUST", field: "reps", value: reps }, at);
    state = reduce(state, { type: "SET_DONE", setId: `set-${i + 1}` }, at);
  });
  return state;
}

/** 80 × 6, 75 × 8, 75 × 8 and face pull 20 × 13 twice: 5 sets, 2.2 tonnes, the 80 kg plate. */
const DAY_B: Lifted[] = [
  ["80.000", 6],
  ["75.000", 8],
  ["75.000", 8],
  ["20.000", 13],
  ["20.000", 13],
];

/** The screens fed by the real reducer, as the workout screen does; Lift is a marker. */
function Harness(props: {
  initial: WorkoutState;
  healthConsent: boolean;
  events: UiEvent[];
  units: "kg" | "lb";
}) {
  const [state, setState] = useState(props.initial);
  const onEvent = (event: UiEvent) => {
    props.events.push(event);
    const withId = (
      event.type === "ADD_SET"
        ? { type: "ADD_SET", setKey: "added" }
        : event.type === "SET_DONE"
          ? { type: "SET_DONE", setId: "new" }
          : event
    ) as WorkoutEvent;
    setState((now) => reduce(now, withId, Date.now()));
  };
  if (state.phase === "empty") return <NothingLogged state={state} onEvent={onEvent} />;
  if (state.status !== "finished") return <p>Lift marker</p>;
  return (
    <FinishSummary
      state={state}
      units={props.units}
      healthConsent={props.healthConsent}
      onEvent={onEvent}
    />
  );
}

const offline = () => {
  throw new TypeError("Failed to fetch");
};

/** No signal at all: everything on screen comes from the phone. */
function noSignal(extra: Record<string, () => Response> = {}) {
  return stubFetch({
    "GET /api/v1/auth/me": offline,
    "POST /api/v1/sync": offline,
    "GET /api/v1/sessions/s-9/summary": offline,
    ...extra,
  });
}

/** The server takes everything and answers the summary with `summary`. */
function withSignal(state: WorkoutState, summary: Partial<SessionSummary>) {
  return stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "POST /api/v1/sync": () =>
      json(taken(state.sessionId, "finished", ...Object.keys(state.sets))),
    "GET /api/v1/sessions/s-9/summary": () =>
      json({
        duration_s: 3360,
        predicted_s: null,
        items: [],
        plates: [],
        record_set_ids: [],
        sets: 5,
        volume_kg: "2200.000",
        totals: { workouts: 41, sets: 715, volume_kg: "7200.000" },
        stacks: [...STACKS, { session_id: "s-9", date: "2026-12-16", workout_name: "Day B", blocks: [true, false, false, false, false] }],
        ...summary,
      }),
  });
}

async function renderFinish(state: WorkoutState, healthConsent = false, units: "kg" | "lb" = "kg") {
  await saveChange(null, state);
  const events: UiEvent[] = [];
  const user = userEvent.setup();
  const view = renderScreen(<Harness initial={state} healthConsent={healthConsent} events={events} units={units} />);
  view.queryClient.setQueryData(ME_KEY, fakeMe);
  await screen.findByRole("heading", { level: 1 });
  return { ...view, events, user };
}

const plateNamed = (name: string) => screen.getByRole("img", { name });
const stacks = () => [...document.querySelectorAll(".finish .wall__stack")];

beforeEach(() => vi.mocked(play).mockClear());
afterEach(() => {
  clearNotices();
  afterCheck.run = null;
});

// ---- From the phone alone

test("from the phone alone: time, sets and weight, the plate won, six stacks with the new one landing", async () => {
  noSignal();
  const { container } = await renderFinish(finished(dayB(), DAY_B));

  expect(screen.getByRole("heading", { level: 1, name: "Day B done" })).toBeVisible();
  expect(screen.getByText("56 minutes, 5 sets, 2.2 tonnes")).toBeVisible();
  expect(plateNamed("Romanian deadlift, 80 kg plate, won")).toBeVisible();
  expect(screen.getByText("80 kg. Yours.")).toBeVisible();

  expect(stacks()).toHaveLength(6);
  expect(container.querySelectorAll(".wall__block--landing")).toHaveLength(5);
  expect(screen.getByText("5 blocks added")).toBeVisible();
  // The plate leads, so the totals line is left out.
  expect(screen.queryByText(/sets so far/)).not.toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Done" })).toBeVisible();
});

test("the time is at most 24 hours, for a workout left open overnight (Review Focus 3)", async () => {
  noSignal();
  await renderFinish(finished(dayB(), DAY_B, { lengthMs: 30 * 60 * MIN }));
  expect(MAX_WORKOUT_S).toBe(24 * 60 * 60);
  expect(screen.getByText("24 hours, 5 sets, 2.2 tonnes")).toBeVisible();
});

test("the reward plays once: win sounds and the blocks land; not again after a reload", async () => {
  noSignal();
  const state = finished(dayB(), DAY_B);
  const first = await renderFinish(state);
  expect(play).toHaveBeenCalledTimes(1);
  expect(play).toHaveBeenCalledWith("win");
  const shown = first.events.filter((e) => e.type === "REWARD_SHOWN");
  expect(shown).toHaveLength(1);
  first.unmount();

  // The screen opened again (a reload): the reward was shown, so it stays still and silent.
  const again = reduce(state, shown[0] as WorkoutEvent, Date.now());
  const second = await renderFinish(again);
  expect(screen.getByText("80 kg. Yours.")).toBeVisible();
  expect(second.container.querySelectorAll(".wall__block--landing")).toHaveLength(0);
  expect(play).toHaveBeenCalledTimes(1);
});

test("the highest plate is large, the others smaller beside it", async () => {
  noSignal();
  await renderFinish(finished(dayB({ rdlBest: "62.500" }), DAY_B));

  const large = plateNamed("Romanian deadlift, 80 kg plate, won");
  const small = plateNamed("Romanian deadlift, 70 kg plate, won");
  expect(Number(large.getAttribute("width"))).toBeGreaterThan(Number(small.getAttribute("width")));
  expect(Number(small.getAttribute("width"))).toBeLessThan(110);
  expect(screen.getByText("80 kg. Yours.")).toBeVisible();
});

test("Beat last time lists only the lifts better than last time, with last time and today", async () => {
  noSignal();
  await renderFinish(finished(dayB(), DAY_B));

  const section = screen.getByRole("region", { name: "Beat last time" });
  const rows = within(section).getAllByRole("listitem");
  expect(rows).toHaveLength(1); // face pull only equalled 20 × 13
  expect(rows[0]).toHaveTextContent("Romanian deadlift");
  expect(rows[0]).toHaveTextContent("Last time 75 × 7");
  expect(rows[0]).toHaveTextContent("Today 80 × 6");
});

test("with nothing beaten the section is left out", async () => {
  noSignal();
  const level: Lifted[] = [
    ["75.000", 7],
    ["70.000", 8],
    ["70.000", 8],
    ["20.000", 13],
    ["20.000", 13],
  ];
  await renderFinish(finished(dayB({ rdlBest: "80.000" }), level));
  expect(screen.queryByRole("region", { name: "Beat last time" })).not.toBeInTheDocument();
  expect(screen.queryByText("Beat last time")).not.toBeInTheDocument();
});

test("with no plate won the wall leads: the last four stacks, blocks added, sets so far", async () => {
  noSignal();
  const sets: Lifted[] = [
    ...Array.from({ length: 15 }, (): Lifted => ["75.000", 8]),
    ["20.000", 13],
    ["20.000", 13],
  ];
  // 9.5 tonnes so far: the 10 tonne plate is not won either.
  const totals = { workouts: 40, sets: 710, volume_kg: "0.000" };
  await renderFinish(finished(dayB({ rdlBest: "80.000", rdlSets: 15, totals }), sets));

  expect(screen.queryByText(/Yours/)).not.toBeInTheDocument();
  expect(stacks()).toHaveLength(4);
  expect(screen.getByText("17 blocks added")).toBeVisible();
  expect(screen.getByText("727 sets so far.")).toBeVisible();
});

test("totals not known (kept by an older version): no plate, and no sets so far", async () => {
  noSignal();
  await renderFinish(finished(dayB({ totals: null }), DAY_B));
  expect(screen.queryByText(/Yours/)).not.toBeInTheDocument();
  expect(screen.getByText("5 blocks added")).toBeVisible();
  expect(screen.queryByText(/sets so far/)).not.toBeInTheDocument();
});

test("the first workout ever: the 1 workout plate, and nothing to compare", async () => {
  noSignal();
  const first = prepared(
    [exerciseItem("i-rdl", RDL, [repsSet("p1", 90)])],
    [preparedItem("i-rdl", RDL, "Romanian deadlift")],
  );
  await renderFinish(finished(first, [["60.000", 8]]));

  expect(plateNamed("1 workout plate, won")).toBeVisible();
  expect(screen.getByText("1 workout. Yours.")).toBeVisible();
  expect(screen.queryByText("Beat last time")).not.toBeInTheDocument();
});

// ---- The server's answer

test("the server's summary replaces the phone's figures, without a second animation or sound", async () => {
  const state = finished(dayB(), DAY_B);
  withSignal(state, {
    plates: [{ family: "weight", value: "90.000", slug: RDL, name: "Romanian deadlift" }],
    items: [
      {
        exercise_slug: RDL,
        records: [],
        compared_to_last: null,
        best: { kg: "80.000", reps: 6, seconds: null, meters: null },
        last_best: { kg: "75", reps: 7, seconds: null, meters: null },
        last_sets: [],
      },
      {
        exercise_slug: "face_pull",
        records: [],
        compared_to_last: null,
        best: { kg: "22.500", reps: 13, seconds: null, meters: null },
        last_best: { kg: "20.000", reps: 13, seconds: null, meters: null },
        last_sets: [],
      },
    ],
  });
  const { container } = await renderFinish(state);
  const landing = () => container.querySelectorAll(".wall__block--landing").length;
  expect(screen.getByText("80 kg. Yours.")).toBeVisible();
  expect(landing()).toBe(5);

  expect(await screen.findByText("90 kg. Yours.")).toBeVisible();
  const section = screen.getByRole("region", { name: "Beat last time" });
  expect(within(section).getAllByRole("listitem")).toHaveLength(2);
  expect(within(section).getByText("Face pull")).toBeVisible();
  expect(play).toHaveBeenCalledTimes(1);
  // The same five blocks are still landing: nothing starts again.
  expect(landing()).toBe(5);
});

test("an answer equal as numbers ('80.000' and 80) changes nothing on screen", async () => {
  const state = finished(dayB(), DAY_B);
  withSignal(state, {
    plates: [{ family: "weight", value: "80.000", slug: RDL, name: "Romanian deadlift" }],
    items: [
      {
        exercise_slug: RDL,
        records: [],
        compared_to_last: null,
        best: { kg: "80.000", reps: 6, seconds: null, meters: null },
        last_best: { kg: "75", reps: 7, seconds: null, meters: null },
        last_sets: [],
      },
      {
        exercise_slug: "face_pull",
        records: [],
        compared_to_last: null,
        best: { kg: "20", reps: 13, seconds: null, meters: null },
        last_best: { kg: "20.000", reps: 13, seconds: null, meters: null },
        last_sets: [],
      },
    ],
  });
  const { container, queryClient } = await renderFinish(state);
  const screenText = () => container.textContent;
  const before = screenText();

  await waitFor(() =>
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["session-summary"] })[0]?.state.status,
    ).toBe("success"),
  );
  expect(screenText()).toBe(before);
  expect(screen.getByText("80 kg. Yours.")).toBeVisible();
  expect(screen.getByText("56 minutes, 5 sets, 2.2 tonnes")).toBeVisible();
  expect(play).toHaveBeenCalledTimes(1);
});

test("a server that counts no set is quoted as it is", async () => {
  const state = finished(dayB(), DAY_B);
  withSignal(state, { sets: 0, volume_kg: "0" });
  await renderFinish(state);
  expect(await screen.findByText("56 minutes, 0 sets")).toBeVisible();
});

test("a lift the phone has no name for is left out, never shown by its slug", async () => {
  const state = finished(dayB(), DAY_B);
  withSignal(state, {
    items: [
      {
        exercise_slug: "mystery_lift",
        records: [],
        compared_to_last: null,
        best: { kg: "50.000", reps: 8, seconds: null, meters: null },
        last_best: { kg: "40.000", reps: 8, seconds: null, meters: null },
        last_sets: [],
      },
    ],
  });
  await renderFinish(state);
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Beat last time" })).not.toBeInTheDocument(),
  );
  expect(screen.queryByText(/mystery_lift/)).not.toBeInTheDocument();
});

test("for pound users weight lifted is in tons of 2000 lb", async () => {
  noSignal();
  await renderFinish(finished(dayB(), DAY_B), false, "lb");
  // 2200 kg is 4850 lb, 2.4 tons.
  expect(screen.getByText("56 minutes, 5 sets, 2.4 tons")).toBeVisible();
});

// ---- Fixing, pain, plan changes, Done

test("Fix a set opens All sets; correcting 800 to 80 takes the plates away (Review Focus 4)", async () => {
  noSignal();
  const typo: Lifted[] = [["800.000", 6], ...DAY_B.slice(1)];
  const { user } = await renderFinish(finished(dayB(), typo));
  expect(screen.getByText("800 kg. Yours.")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Fix a set" }));
  const sheet = screen.getByRole("dialog", { name: "All sets" });
  await user.click(within(sheet).getByRole("button", { name: /800 × 6/ }));
  const weight = within(sheet).getByRole("textbox", { name: /weight/i });
  await user.clear(weight);
  await user.type(weight, "80{Enter}");
  await user.click(within(sheet).getByRole("button", { name: "Save" }));
  await user.click(within(sheet).getByRole("button", { name: "Close" }));

  expect(screen.queryByText("800 kg. Yours.")).not.toBeInTheDocument();
  expect(screen.getByText("80 kg. Yours.")).toBeVisible();
  expect(screen.queryByRole("img", { name: /800 kg plate/ })).not.toBeInTheDocument();
  // The fixed workout is saved on the phone, to be sent and counted again.
  await waitFor(async () => expect((await loadSession("s-9"))?.sets["set-1"]?.kg).toBe("80.000"));
});

test("pain in the last set, only with consent", async () => {
  noSignal();
  const state = finished(dayB(), DAY_B);
  const { user, events, unmount } = await renderFinish(state, true);

  await user.click(screen.getByRole("button", { name: "Pain in the last set, optional" }));
  await user.click(within(screen.getByRole("dialog", { name: "Pain" })).getByRole("button", { name: "3" }));
  expect(events).toContainEqual({ type: "SET_PAIN", setId: "set-5", value: 3 });
  expect(screen.getByRole("button", { name: "Pain in the last set: 3" })).toBeVisible();
  unmount();

  await renderFinish(state, false);
  expect(screen.queryByRole("button", { name: /Pain in the last set/ })).not.toBeInTheDocument();
});

test("pain goes to the last live set, also after the last one was removed in Fix a set", async () => {
  noSignal();
  const { user, events } = await renderFinish(finished(dayB(), DAY_B), true);

  await user.click(screen.getByRole("button", { name: "Fix a set" }));
  const sheet = screen.getByRole("dialog", { name: "All sets" });
  await user.click(within(sheet).getAllByRole("button", { name: /20 × 13/ }).at(-1)!);
  await user.click(within(sheet).getByRole("button", { name: "Remove set" }));
  await user.click(within(sheet).getByRole("button", { name: "Close" }));

  await user.click(screen.getByRole("button", { name: "Pain in the last set, optional" }));
  await user.click(within(screen.getByRole("dialog", { name: "Pain" })).getByRole("button", { name: "2" }));
  expect(events).toContainEqual({ type: "SET_PAIN", setId: "set-4", value: 2 });
});

test("plan changes are asked only when there are some", async () => {
  noSignal();
  const { unmount } = await renderFinish(finished(dayB(), DAY_B));
  expect(screen.queryByText("Save these changes to your plan?")).not.toBeInTheDocument();
  unmount();

  const added = finished(dayB(), [["80.000", 6], ...DAY_B.slice(1, 3), ["75.000", 8], ...DAY_B.slice(3)], {
    change: (s, at) => reduce(s, { type: "ADD_SET", setKey: "extra" }, at),
  });
  await renderFinish(added);
  expect(screen.getByRole("heading", { name: "Save these changes to your plan?" })).toBeVisible();
  expect(screen.getByText("Added a set to Romanian deadlift")).toBeVisible();
});

test("with only skips there is no question about the plan", async () => {
  noSignal();
  await renderFinish(
    finished(dayB(), DAY_B.slice(3), {
      change: (s, at) => reduce(s, { type: "SKIP_ITEM", itemId: "i-rdl" }, at),
    }),
  );
  expect(screen.getByRole("heading", { level: 1, name: "Day B done" })).toBeVisible();
  expect(screen.queryByText("Save these changes to your plan?")).not.toBeInTheDocument();
  expect(screen.queryByText(/Skipped/)).not.toBeInTheDocument();
});

test("Save to plan and Not now are both filled secondaries; a 409 shows the existing message", async () => {
  noSignal({
    "PATCH /api/v1/plans/plan-1": () =>
      json({ error: { code: "plan_changed", detail: null } }, 409),
  });
  const state = finished(dayB(), [["80.000", 6], ...DAY_B], {
    change: (s, at) => reduce(s, { type: "ADD_SET", setKey: "extra" }, at),
  });
  const { user } = await renderFinish(state);

  const save = screen.getByRole("button", { name: "Save to plan" });
  const notNow = screen.getByRole("button", { name: "Not now" });
  // Spec §2.4 and picture finish-end-phone: two secondaries; Done is the one primary.
  expect(save.className).toBe(notNow.className);
  expect(notNow).toHaveClass("button--secondary");
  expect(save).not.toHaveClass("button--primary");

  await user.click(save);
  expect(
    await screen.findByText(
      "Your plan changed since this workout started, so these changes were not saved. You can make them in the plan.",
    ),
  ).toBeVisible();
});

test("a workout sent without its plan's revision offers no change to the plan", async () => {
  noSignal();
  const prepared = dayB();
  prepared.session_template.plan_revision_id = null; // the server would refuse the change
  await renderFinish(
    finished(prepared, [["80.000", 6], ...DAY_B], {
      change: (s, at) => reduce(s, { type: "ADD_SET", setKey: "extra" }, at),
    }),
  );
  expect(screen.queryByText("Save these changes to your plan?")).not.toBeInTheDocument();
});

test("Done goes to Today", async () => {
  noSignal();
  const { user, router } = await renderFinish(finished(dayB(), DAY_B));
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  // Without signal this phone keeps its copy, to send later.
  expect(await loadSession("s-9")).not.toBeNull();
});

test("Done is busy once, and on a hung connection goes to Today after 1.5 s, keeping the copy", async () => {
  // Only the timers Done waits with: IndexedDB keeps its own.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  // A hung connection: each send waits until the test lets it go.
  const waiting: (() => void)[] = [];
  try {
    const state = finished(dayB(), DAY_B);
    stubFetch({
      "GET /api/v1/auth/me": () => json(fakeMe),
      "POST /api/v1/sync": () =>
        new Promise<Response>((_, reject) =>
          waiting.push(() => reject(new TypeError("Failed to fetch"))),
        ) as unknown as Response,
      "GET /api/v1/sessions/s-9/summary": offline,
    });
    const { router } = await renderFinish(state);
    // With fake timers userEvent moves them on itself.
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const done = screen.getByRole("button", { name: "Done" });

    await user.click(done);
    // Busy at once: a busy button ignores a second tap (Button), so it cannot leave twice.
    await waitFor(() => expect(done).toHaveAttribute("aria-busy", "true"));
    await user.click(done);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(router.state.location.pathname).not.toBe("/");

    // The send still hangs: after 1.5 s the tap goes to Today anyway.
    await act(() => vi.advanceTimersByTimeAsync(1500));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    // Nothing is lost: the copy waits on this phone, and the queue sends it later.
    expect(await loadSession("s-9")).not.toBeNull();
  } finally {
    for (const release of waiting.splice(0)) release();
    vi.useRealTimers();
  }
});

test.each([
  { name: "Done lets go of a workout the server has", fix: false },
  { name: "Done keeps a workout fixed just after it was sent", fix: true },
])("$name", async ({ fix }) => {
  const state = finished(dayB(), DAY_B);
  stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "POST /api/v1/sync": () =>
      json(taken("s-9", "finished", ...Object.keys(state.sets))),
    "GET /api/v1/sessions/s-9/summary": offline,
  });
  const { user, router } = await renderFinish(state);
  const note: WorkoutEvent = { type: "SET_NOTE", setId: "set-1", note: "Belt" };
  if (fix) afterCheck.run = () => saveChange(state, reduce(state, note, Date.now()));

  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));

  const kept = await loadSession("s-9");
  if (fix) expect(kept?.sets["set-1"]?.note).toBe("Belt");
  else expect(kept).toBeNull();
});

// ---- Nothing logged yet

function nothingLogged(skip: string[]): WorkoutState {
  const now = Date.now();
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-9", planId: "plan-1", prepared: dayB() });
  state = reduce(state, { type: "START" }, now - 5 * MIN);
  for (const itemId of skip) state = reduce(state, { type: "SKIP_ITEM", itemId }, now);
  return reduce(state, { type: "FINISH" }, now);
}

test("nothing logged: the workout does not finish; Bring back an exercise", async () => {
  noSignal();
  const state = nothingLogged(["i-rdl", "i-fp"]);
  expect(state.phase).toBe("empty");
  const { user } = await renderFinish(state);

  expect(screen.getByRole("heading", { level: 1, name: "Nothing logged yet" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Leave workout" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Delete this workout" })).toBeVisible();
  // Every exercise skipped: no time is left, and no "0 min left" says so (spec §1).
  expect(screen.queryByText(/min left/)).not.toBeInTheDocument();

  // Two were skipped: pick which one comes back.
  await user.click(screen.getByRole("button", { name: "Bring back an exercise" }));
  await user.click(
    within(screen.getByRole("dialog", { name: "Bring back an exercise" })).getByRole("button", {
      name: "Face pull",
    }),
  );
  expect(screen.getByText("Lift marker")).toBeInTheDocument();
});

test("nothing logged: each half of a skipped superset comes back alone", async () => {
  noSignal();
  const now = Date.now();
  const skips: WorkoutEvent[] = ["m-a", "m-b"].map((itemId) => ({ type: "SKIP_ITEM", itemId }));
  const events: WorkoutEvent[] = [{ type: "START" }, ...skips];
  const { user, events: sent } = await renderFinish(
    events.reduce<WorkoutState>(
      (state, event) => reduce(state, event, now),
      createWorkout({ owner: fakeMe.id, sessionId: "s-9", planId: "plan-1", prepared: supersetWorkout() }),
    ),
  );

  await user.click(screen.getByRole("button", { name: "Bring back an exercise" }));
  const sheet = screen.getByRole("dialog", { name: "Bring back an exercise" });
  expect(within(sheet).getByRole("button", { name: "Face pull" })).toBeVisible();
  await user.click(within(sheet).getByRole("button", { name: "Lateral raise" }));
  expect(sent).toContainEqual({ type: "UNSKIP_ITEM", itemId: "m-b" });
});

test("nothing logged and nothing skipped: Go on goes to the first exercise", async () => {
  noSignal();
  const { user, events } = await renderFinish(nothingLogged([]));
  expect(screen.queryByRole("button", { name: "Bring back an exercise" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Go on" }));
  expect(events).toContainEqual({ type: "RESUME_EMPTY" });
  expect(screen.getByText("Lift marker")).toBeInTheDocument();
});

test("Delete this workout asks first, deletes it and goes to Today", async () => {
  await rememberUser(fakeMe);
  const fetchMock = noSignal({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "DELETE /api/v1/sessions/s-9": () => new Response(null, { status: 204 }),
  });
  const { user, router } = await renderFinish(nothingLogged(["i-rdl"]));

  await user.click(screen.getByRole("button", { name: "Delete this workout" }));
  const dialog = screen.getByRole("alertdialog", { name: "Delete this workout?" });
  expect(within(dialog).getByRole("button", { name: "Keep" })).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Delete workout" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true);
  expect(await loadSession("s-9")).toBeNull();
});
