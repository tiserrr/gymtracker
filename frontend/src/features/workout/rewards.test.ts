// What a set earned (spec §4.1, §4.2, §4.4, §5; ADR 0005; plan 2 Task 5): plates, blocks and
// records worked out on the phone, during and after a workout, and the kept prepared workouts
// that carry them to the next workout without signal. Invented lifts, figures and ids.
import { QueryClient } from "@tanstack/react-query";

import { setQueryClient } from "../../api/client";
import type { components } from "../../api/schema";
import type { Marks } from "../../lib/bests";
import { milestoneGoal, weightGoal } from "../../lib/plates";
import { ask } from "../../offline/asks";
import { cachedPrepared, cachePrepared, db, type PreparedRecord } from "../../offline/db";
import keptPrepared from "../../offline/kept/prepared.json";
import { saveSession } from "../../offline/queue";
import { finishedWorkouts } from "../../offline/today";
import { toSessionUpsert } from "../../offline/sync";
import { readPrepared } from "../../offline/upgrade";
import { fakeMe, json, onItsWay, stubFetch } from "../../test/render";
import { serverHas } from "../../test/syncServer";
import {
  benchWorkout,
  exerciseItem,
  exerciseSummary,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
  substitute,
  supersetWorkout,
  swapTo,
} from "../../test/workoutFixtures";
import {
  beatLastTime,
  beatsLast,
  better,
  finishedStacks,
  foldOf,
  liftPlate,
  type Reward,
  sessionReward,
  setsDone,
  sinceLastRest,
  withFolds,
} from "./rewards";
import {
  createWorkout,
  currentStep,
  type PreparedWorkout,
  reduce,
  type StepView,
  type WorkoutState,
} from "./workoutMachine";
import { foldSaved, loadWorkout, preparedWorkout, saveChange } from "./workoutStore";

type PreparedItem = components["schemas"]["PreparedItem"];
type Stack = components["schemas"]["Stack"];

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const RDL = "romanian_deadlift";
const TOTALS = { workouts: 40, sets: 700, volume_kg: "5000.000" };
const NOTHING: Reward = { plates: [], goal: null, goalBefore: null, blocks: [], records: [] };

function marks(start: string | null, best: string | null, extra: Partial<Marks> = {}): Marks {
  return {
    start_kg: start,
    left_kg: best,
    right_kg: best,
    reps: null,
    seconds: null,
    meters: null,
    sessions: 3,
    ...extra,
  };
}

const withEquipment = (slug: string, name: string, equipment: string) => ({
  ...exerciseSummary(slug, name),
  equipment,
});

/** Romanian deadlift (barbell), `count` sets with 90 s rests, with the given marks. */
function rdlWorkout(
  liftMarks: Marks | null,
  item: Partial<PreparedItem> = {},
  workout: Partial<PreparedWorkout> = {},
  count = 3,
): PreparedWorkout {
  const sets = Array.from({ length: count }, (_, i) => repsSet(`p${i + 1}`, 90));
  const made = prepared(
    [exerciseItem("i-rdl", RDL, sets)],
    [preparedItem("i-rdl", RDL, "Romanian deadlift", { marks: liftMarks, ...item })],
    { totals: TOTALS },
  );
  return { ...made, ...workout };
}

function begin(workout: PreparedWorkout, sessionId = "s-1", at = T0): WorkoutState {
  const state = createWorkout({ owner: fakeMe.id, sessionId, planId: "plan-1", prepared: workout });
  return reduce(state, { type: "START" }, at);
}

/** Type the figures of the set on screen, then Set done. */
function lift(
  state: WorkoutState,
  setId: string,
  kg: string | null,
  reps: number,
  now: number,
): WorkoutState {
  let next = reduce(state, { type: "ADJUST", field: "kg", value: kg }, now);
  next = reduce(next, { type: "ADJUST", field: "reps", value: reps }, now);
  return reduce(next, { type: "SET_DONE", setId }, now);
}

const skipRest = (state: WorkoutState, now: number) => reduce(state, { type: "REST_SKIP" }, now);
const step = (state: WorkoutState): StepView => currentStep(state)!;

const weightPlate = (value: number, slug = RDL, name = "Romanian deadlift") => ({
  family: "weight",
  value,
  slug,
  name,
});

// ---- During the workout: the round just done (spec §4.2)

test("one set wins two plates, the highest first", () => {
  const before = marks("62.500", "62.500");
  const state = lift(begin(rdlWorkout(before)), "a", "85.000", 8, T0 + MIN);
  expect(state.phase).toBe("rest");

  const reward = sinceLastRest(state, "kg");
  expect(reward.plates).toEqual([weightPlate(80), weightPlate(70)]);
  expect(reward.goalBefore).toEqual(weightGoal(before, "barbell", "kg"));
  expect(reward.goal).toMatchObject({ family: "weight", next: 90, base: 80, toGo: 5 });
  expect(reward.blocks).toEqual([true]);
  expect(reward.records).toEqual(["a"]);
  expect(sessionReward(state, "kg").plates).toEqual([weightPlate(80), weightPlate(70)]);
});

test("in pounds the plates are pounds", () => {
  const state = lift(begin(rdlWorkout(marks("62.500", "62.500"))), "a", "80.000", 8, T0 + MIN);
  // 62.5 kg is 137.8 lb and 80 kg is 176.4 lb: the 140 and the 160 lb plates.
  expect(sinceLastRest(state, "lb").plates).toEqual([weightPlate(160), weightPlate(140)]);
});

function superset(): PreparedWorkout {
  const member = (id: string, exercise: string) => ({
    id,
    exercise,
    cues: "",
    side: null,
    target: { kind: "reps" as const, min: 8, max: 12 },
    weight_kg: "20.000",
  });
  return prepared(
    [
      {
        type: "group",
        id: "g-1",
        kind: "superset",
        rounds: 2,
        rest_after_round_s: 60,
        members: [member("m-a", RDL), member("m-b", "face_pull")],
      },
    ],
    [
      preparedItem("m-a", RDL, "Romanian deadlift", {
        group_id: "g-1",
        marks: marks("62.500", "75.000"),
      }),
      preparedItem("m-b", "face_pull", "Face pull", {
        group_id: "g-1",
        exercise: withEquipment("face_pull", "Face pull", "cable"),
        marks: marks("20.000", "25.000"),
      }),
    ],
    { totals: TOTALS },
  );
}

test("a superset gives nothing at the click and both blocks at the round's rest", () => {
  let state = lift(begin(superset()), "a1", "80.000", 6, T0 + MIN);
  expect(state.phase).toBe("lift"); // no rest between the two exercises
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);

  state = lift(state, "b1", "20.000", 12, T0 + 2 * MIN);
  expect(state.phase).toBe("rest");
  const reward = sinceLastRest(state, "kg");
  expect(reward.blocks).toEqual([true, false]);
  expect(reward.records).toEqual(["a1"]);
  expect(reward.plates).toEqual([weightPlate(80)]);
  // The goal is the round's lift nearest its next plate: face pull, half way from 20 to 30.
  expect(reward.goal).toMatchObject({ next: 30, fraction: 0.5 });
  expect(reward.goalBefore).toEqual(reward.goal);

  // The last round ends the workout: no rest, so its reward plays on Finish.
  state = lift(skipRest(state, T0 + 3 * MIN), "a2", "80.000", 6, T0 + 4 * MIN);
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);
  state = lift(state, "b2", "20.000", 12, T0 + 5 * MIN);
  expect(state.status).toBe("finished");
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);
  expect(sessionReward(state, "kg").blocks).toEqual([true, false, false, false]);
});

function oneArmRow(): PreparedWorkout {
  const each = (id: string) => repsSet(id, 45, { side: "each" });
  return prepared(
    [exerciseItem("i-row", "one_arm_row", [each("p1"), each("p2")])],
    [
      preparedItem("i-row", "one_arm_row", "One-arm row", {
        exercise: withEquipment("one_arm_row", "One-arm row", "dumbbell"),
        marks: marks("20.000", "20.000"),
      }),
    ],
    { totals: TOTALS },
  );
}

test("a one-sided set gives one block, after the second side", () => {
  let state = lift(begin(oneArmRow()), "r1", "25.000", 10, T0 + MIN); // right
  expect(state.phase).toBe("lift");
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);

  state = reduce(state, { type: "SET_DONE", setId: "l1" }, T0 + 2 * MIN); // left, same figures
  expect(state.phase).toBe("rest");
  const reward = sinceLastRest(state, "kg");
  expect(reward.blocks).toEqual([true]);
  expect(reward.records).toEqual(["l1"]); // the plate comes when both sides reach it
  expect(reward.plates).toEqual([weightPlate(25, "one_arm_row", "One-arm row")]);
});

test("a held lift gives blocks but no goal", () => {
  const held = rdlWorkout(marks("62.500", "75.000"), {
    suggestion: { reason: "hold_pain", sets: [] },
  });
  const state = lift(begin(held), "a", "75.000", 8, T0 + MIN);

  const reward = sinceLastRest(state, "kg");
  expect(reward.blocks).toEqual([false]);
  expect(reward.goal).toBeNull();
  expect(reward.goalBefore).toBeNull();
  // On Finish the goal falls back to the next "workouts done" plate.
  expect(sessionReward(state, "kg").goal).toEqual(milestoneGoal("workouts", 41));
  expect(liftPlate(state, step(state), "kg")).toEqual({ kind: "plain" });

  const deload = begin(rdlWorkout(marks("62.500", "75.000"), {
    suggestion: { reason: "deload", sets: [] },
  }));
  expect(liftPlate(deload, step(deload), "kg")).toEqual({ kind: "plain" });
});

test("a removed set takes its plate away", () => {
  let state = lift(begin(rdlWorkout(marks("62.500", "75.000"))), "a", "80.000", 6, T0 + MIN);
  expect(sinceLastRest(state, "kg").plates).toEqual([weightPlate(80)]);

  state = reduce(state, { type: "SET_REMOVE", setId: "a" }, T0 + MIN + 5_000);
  expect(state.phase).toBe("rest"); // the rest goes on
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);
  expect(sessionReward(state, "kg").plates).toEqual([]);
});

test("a weight typed by mistake wins plates until it is corrected (Review Focus 4)", () => {
  let state = lift(begin(rdlWorkout(marks("62.500", "75.000"))), "a", "800.000", 6, T0 + MIN);
  const typo = sessionReward(state, "kg").plates;
  expect(typo[0]).toEqual(weightPlate(800));
  expect(typo).toHaveLength(73); // 80, 90 ... 800

  state = reduce(state, { type: "SET_EDIT", setId: "a", values: { kg: "80.000" } }, T0 + 2 * MIN);
  expect(sessionReward(state, "kg").plates).toEqual([weightPlate(80)]);
});

test("weight lifted wins its plate when the round passes it", () => {
  const workout = rdlWorkout(marks("62.500", "100.000"), {}, {
    totals: { workouts: 40, sets: 700, volume_kg: "9950.500" },
  });
  const state = lift(begin(workout), "a", "60.000", 1, T0 + MIN);
  expect(sinceLastRest(state, "kg").plates).toEqual([
    { family: "lifted", value: 10, slug: null, name: null },
  ]);
});

// ---- After the last set: the whole workout (spec §4.4)

test("the last set of the first workout ever gives the 1-workout plate", () => {
  const first = rdlWorkout(null, {}, { totals: { workouts: 0, sets: 0, volume_kg: "0" } }, 1);
  let state = begin(first);
  expect(liftPlate(state, step(state), "kg")).toEqual({ kind: "work", done: 0, total: 1 });

  state = lift(state, "a", "60.000", 8, T0 + MIN);
  expect(state.status).toBe("finished");
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);
  const reward = sessionReward(state, "kg");
  expect(reward.plates).toEqual([{ family: "workouts", value: 1, slug: null, name: null }]);
  expect(reward.blocks).toEqual([false]); // the first session of a lift sets no best
  expect(reward.records).toEqual([]);
  expect(reward.goal).toEqual(milestoneGoal("workouts", 1));
  expect(reward.goalBefore).toEqual(milestoneGoal("workouts", 0));
});

test("plates go highest first: weight by fraction of start, then workouts, then lifted", () => {
  const workout = prepared(
    [
      exerciseItem("i-squat", "squat", [repsSet("p1", 90)]),
      exerciseItem("i-press", "press", [repsSet("p2", 90)]),
    ],
    [
      preparedItem("i-squat", "squat", "Squat", { marks: marks("100.000", "100.000") }),
      preparedItem("i-press", "press", "Press", { marks: marks("20.000", "20.000") }),
    ],
    { totals: { workouts: 49, sets: 700, volume_kg: "9990.000" } },
  );
  let state = lift(begin(workout), "a", "110.000", 1, T0 + MIN);
  state = lift(skipRest(state, T0 + 2 * MIN), "b", "30.000", 1, T0 + 3 * MIN);

  expect(sessionReward(state, "kg").plates).toEqual([
    weightPlate(30, "press", "Press"), // 1.5 times its start
    weightPlate(110, "squat", "Squat"), // 1.1 times
    { family: "workouts", value: 50, slug: null, name: null },
    { family: "lifted", value: 10, slug: null, name: null },
  ]);
  // The goal is the lift nearest its next plate: both just won one, the first done leads.
  expect(sessionReward(state, "kg").goal).toMatchObject({ family: "weight", next: 120 });
});

test("warm-up sets never count (ADR row 12)", () => {
  const warmups = [{ kg: "90.000", reps: 1 }];
  const workout = rdlWorkout(marks("62.500", "62.500"), { warmups }, {}, 1);
  let state = begin(workout);
  expect(step(state).kind).toBe("warmup");
  expect(liftPlate(state, step(state), "kg")).toEqual({ kind: "work", done: 0, total: 1 });

  state = lift(state, "w", "90.000", 1, T0 + MIN);
  expect(state.phase).toBe("rest");
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);

  state = lift(skipRest(state, T0 + 2 * MIN), "a", "80.000", 8, T0 + 3 * MIN);
  expect(sessionReward(state, "kg")).toMatchObject({
    plates: [weightPlate(80), weightPlate(70)],
    blocks: [true],
    records: ["a"],
  });
});

test("a warm-up logged again after a working set does not replay that set's reward", () => {
  const warmups = [{ kg: "40.000", reps: 5 }];
  const workout = rdlWorkout(marks("62.500", "62.500"), { warmups }, {}, 2);
  let state = lift(begin(workout), "w", "40.000", 5, T0 + MIN);
  state = lift(skipRest(state, T0 + 2 * MIN), "a", "85.000", 8, T0 + 3 * MIN);
  expect(sinceLastRest(state, "kg").plates).toEqual([weightPlate(80), weightPlate(70)]);
  state = skipRest(state, T0 + 4 * MIN);

  // Removing the warm-up takes the cursor back to it; its rest has nothing to show.
  state = reduce(state, { type: "SET_REMOVE", setId: "w" }, T0 + 5 * MIN);
  expect(step(state).kind).toBe("warmup");
  state = lift(state, "w2", "40.000", 5, T0 + 6 * MIN);
  expect(state.phase).toBe("rest");
  expect(sinceLastRest(state, "kg")).toEqual(NOTHING);
});

test("a swapped exercise's sets count for the exercise done (ADR row 14)", () => {
  const workout = rdlWorkout(marks("62.500", "75.000"), {
    substitutes: [
      substitute("good_morning", "Good morning"),
      substitute("front_squat", "Front squat"),
    ],
    substitute_marks: { good_morning: marks("40.000", "40.000") },
  });
  // A substitute never done before has no start yet: sets done, not a plate.
  const fresh = reduce(begin(workout), swapTo("i-rdl", "front_squat", workout), T0);
  expect(liftPlate(fresh, step(fresh), "kg")).toMatchObject({ kind: "work" });

  let state = reduce(begin(workout), swapTo("i-rdl", "good_morning", workout), T0);
  state = lift(state, "a", "50.000", 8, T0 + MIN);

  expect(sinceLastRest(state, "kg").plates).toEqual([
    weightPlate(50, "good_morning", "Good morning"),
  ]);
  expect(liftPlate(state, step(state), "kg")).toMatchObject({ kind: "next", goal: { next: 60 } });
});

// ---- The plate on Lift (spec §4.1)

test("the lift's plate is its next plate, with today's sets counted", () => {
  const before = marks("62.500", "75.000");
  let state = begin(rdlWorkout(before));
  expect(liftPlate(state, step(state), "kg")).toEqual({
    kind: "next",
    goal: weightGoal(before, "barbell", "kg"),
  });

  state = skipRest(lift(state, "a", "80.000", 6, T0 + MIN), T0 + 2 * MIN);
  expect(liftPlate(state, step(state), "kg")).toMatchObject({ kind: "next", goal: { next: 90 } });
});

test("the work plate counts sets done of the whole workout", () => {
  const workout = prepared(
    [
      exerciseItem("i-row", "one_arm_row", [
        repsSet("p1", 45, { side: "each" }),
        repsSet("p2", 45, { side: "each" }),
      ]),
      exerciseItem("i-rdl", RDL, [repsSet("p3", 90)]),
    ],
    [preparedItem("i-row", "one_arm_row", "One-arm row"), preparedItem("i-rdl", RDL, "RDL")],
    { totals: TOTALS },
  );
  let state = begin(workout); // no marks: never done, no start yet
  expect(liftPlate(state, step(state), "kg")).toEqual({ kind: "work", done: 0, total: 3 });

  state = lift(state, "r1", "20.000", 10, T0 + MIN); // one side is not a set yet
  expect(liftPlate(state, step(state), "kg")).toEqual({ kind: "work", done: 0, total: 3 });
  state = reduce(state, { type: "SET_DONE", setId: "l1" }, T0 + 2 * MIN);
  state = skipRest(state, T0 + 3 * MIN);
  expect(liftPlate(state, step(state), "kg")).toEqual({ kind: "work", done: 1, total: 3 });

  // A skipped exercise leaves the count.
  state = reduce(state, { type: "SKIP_ITEM", itemId: "i-rdl" }, T0 + 4 * MIN);
  expect(liftPlate(state, step(state), "kg")).toEqual({ kind: "work", done: 1, total: 2 });
});

test("sets of a skipped member do not count towards the total", () => {
  let state = reduce(begin(supersetWorkout()), { type: "SET_DONE", setId: "a1" }, T0 + MIN);
  expect(setsDone(state)).toEqual({ kind: "work", done: 1, total: 6 });
  // The set logged stays; the two not done leave, the partner's three stay.
  state = reduce(state, { type: "SKIP_ITEM", itemId: "m-a" }, T0 + 2 * MIN);
  expect(setsDone(state)).toEqual({ kind: "work", done: 1, total: 4 });
});

test("work, not a goal, without plates for the equipment or without known totals", () => {
  const bodyOnly = rdlWorkout(marks("10.000", "20.000"), {
    exercise: withEquipment(RDL, "Romanian deadlift", "body only"),
  });
  const noLadder = begin(bodyOnly);
  expect(liftPlate(noLadder, step(noLadder), "kg")).toMatchObject({ kind: "work" });

  // Kept by an older version: totals not known, so no goal, plate or record.
  const old = rdlWorkout(marks("62.500", "75.000"), {}, { totals: null });
  const unknown = lift(begin(old), "a", "90.000", 6, T0 + MIN);
  expect(liftPlate(unknown, step(unknown), "kg")).toEqual({ kind: "work", done: 1, total: 3 });
  expect(sinceLastRest(unknown, "kg")).toEqual({ ...NOTHING, blocks: [false] });
  expect(sessionReward(unknown, "kg")).toEqual({ ...NOTHING, blocks: [false] });

  // An exercise the server sent nothing for: no marks, no equipment, no plates.
  const items = [exerciseItem("i-x", "mystery", [repsSet("p1", 60)])];
  const bare = begin(prepared(items, [], { totals: TOTALS }));
  expect(liftPlate(bare, step(bare), "kg")).toMatchObject({ kind: "work" });
  const odd = lift(bare, "x", "50.000", 5, T0 + MIN);
  expect(sessionReward(odd, "kg").plates).toEqual([]);
});

// ---- Better than last time (spec §5.5)

test("beatsLast compares the same set number: estimated max, else reps, time or distance", () => {
  const shown = step(begin(benchWorkout()));
  const figures = (kg: string | null, reps: number | null, duration_s: number | null = null) => ({
    kg,
    reps,
    duration_s,
    distance_m: null,
  });
  const beats = (today: ReturnType<typeof figures>, last: ReturnType<typeof figures>) =>
    beatsLast({ ...shown, values: today, last: { ...last, set_index: 0, side: null, pain: null } });

  expect(beats(figures("75.000", 8), figures("75.000", 7))).toBe(true);
  expect(beats(figures("80.000", 6), figures("75.000", 7))).toBe(true); // 96 over 92.5
  expect(beats(figures("72.500", 8), figures("75.000", 7))).toBe(false); // 91.8 under 92.5
  expect(beats(figures(null, null, 40), figures(null, null, 35))).toBe(true);
  expect(beats(figures(null, null, 35), figures(null, null, 35))).toBe(false);
  expect(beatsLast({ ...shown, last: undefined })).toBe(false); // nothing to compare
  // One rep is the weight itself; no weight or no reps is no estimate.
  expect(beats(figures("100.000", 1), figures("90.000", 3))).toBe(true); // 100 over 99
  expect(beats(figures("0.000", 12), figures(null, 10))).toBe(true);
  expect(beats(figures("50.000", 0), figures(null, 1))).toBe(false);
});

// ---- Finish: better than last time by the best sets (spec §4.4, §5.5)

/** Last time's sets as the prepared workout carries them. */
function lastSession(sets: [string | null, number | null, number | null][]) {
  return {
    date: "2026-12-04",
    sets: sets.map(([kg, reps, duration_s], set_index) => ({
      set_index,
      kg,
      reps,
      duration_s,
      distance_m: null,
      side: null,
      pain: null,
    })),
  };
}

test("Finish compares the best sets: only lifts better than last time, last and today", () => {
  const workout = prepared(
    [
      exerciseItem("i-rdl", RDL, [repsSet("p1", 90), repsSet("p2", 90)]),
      exerciseItem("i-fp", "face_pull", [repsSet("q1", 60), repsSet("q2", 60)]),
    ],
    [
      // Last time 75 × 7 was the best (92.5); today 80 × 6 (96) beats it although set 2 is lower.
      preparedItem("i-rdl", RDL, "Romanian deadlift", {
        last: lastSession([["75.000", 7, null], ["70.000", 8, null]]),
      }),
      preparedItem("i-fp", "face_pull", "Face pull", {
        last: lastSession([["20.000", 13, null], ["20.000", 13, null]]),
      }),
    ],
  );
  let state = lift(begin(workout), "a", "80.000", 6, T0 + MIN);
  state = lift(skipRest(state, T0 + MIN), "b", "60.000", 8, T0 + 2 * MIN);
  state = lift(skipRest(state, T0 + 2 * MIN), "c", "20.000", 13, T0 + 3 * MIN);
  state = lift(skipRest(state, T0 + 3 * MIN), "d", "20.000", 12, T0 + 4 * MIN);
  expect(state.status).toBe("finished");

  // Face pull only equalled its best: it is left out.
  expect(beatLastTime(state)).toEqual([
    {
      slug: RDL,
      name: "Romanian deadlift",
      last: { kg: "75.000", reps: 7, seconds: null, meters: null },
      today: { kg: "80.000", reps: 6, seconds: null, meters: null },
    },
  ]);
});

test("Finish: a first time, a swap and a timed lift", () => {
  const plank = { ...exerciseSummary("side_plank", "Side plank", "time") };
  const workout = prepared(
    [
      exerciseItem("i-rdl", RDL, [repsSet("p1", 90)]),
      exerciseItem("i-new", "hip_thrust", [repsSet("n1", 90)]),
      exerciseItem("i-plank", "side_plank", [
        repsSet("t1", 60, { target: { kind: "time", min_s: 30, max_s: 40 }, weight_kg: null }),
      ]),
    ],
    [
      preparedItem("i-rdl", RDL, "Romanian deadlift", {
        last: lastSession([["75.000", 7, null]]),
        substitutes: [substitute("good_morning", "Good morning")],
      }),
      preparedItem("i-new", "hip_thrust", "Hip thrust"), // never done: nothing to compare
      preparedItem("i-plank", "side_plank", "Side plank", {
        exercise: plank,
        last: lastSession([[null, null, 35]]),
      }),
    ],
  );
  // Swapped: last time was another exercise, so there is no comparison.
  let state = reduce(begin(workout), swapTo("i-rdl", "good_morning", workout), T0);
  state = lift(state, "a", "90.000", 8, T0 + MIN);
  state = lift(skipRest(state, T0 + MIN), "b", "60.000", 8, T0 + 2 * MIN);
  state = skipRest(state, T0 + 2 * MIN);
  state = reduce(state, { type: "ADJUST", field: "duration_s", value: 40 }, T0 + 3 * MIN);
  state = reduce(state, { type: "SET_DONE", setId: "c" }, T0 + 3 * MIN);
  expect(state.status).toBe("finished");

  expect(beatLastTime(state)).toEqual([
    {
      slug: "side_plank",
      name: "Side plank",
      last: { kg: null, reps: null, seconds: 35, meters: null },
      today: { kg: null, reps: null, seconds: 40, meters: null },
    },
  ]);
});

test("an exercise swapped in from the list: its own bests decide its plate and 'Beat last time'", () => {
  const press = listedExercise("machine_press", "Machine press", {
    done: {
      last: lastSession([["57.500", 8, null]]),
      marks: marks("40.000", "57.500"),
      held: null,
    },
  });
  const workout = rdlWorkout(marks("62.500", "200.000"), {}, {}, 1);
  const swap = { type: "SWAP", itemId: "i-rdl", to: { exercise: press, eachSide: false } } as const;
  const state = lift(reduce(begin(workout), swap, T0), "a", "60.000", 8, T0 + MIN);
  expect(sessionReward(state, "kg").plates).toEqual([
    weightPlate(60, "machine_press", "Machine press"),
  ]);
  expect(beatLastTime(state)).toMatchObject([
    { slug: "machine_press", last: { kg: "57.500" }, today: { kg: "60.000" } },
  ]);
});

test("better compares two best sets as the server's summary gives them", () => {
  const set = (kg: string | null, reps: number | null, seconds: number | null = null) => ({
    kg,
    reps,
    seconds,
    meters: null,
  });
  expect(better(set("80.000", 6), set("75.000", 7))).toBe(true);
  expect(better(set("75.000", 7), set("75.000", 7))).toBe(false);
  expect(better(set("70.000", 8), set("75.000", 7))).toBe(false);
  expect(better(set(null, 12), set(null, 10))).toBe(true);
  expect(better(set(null, null, 40), set(null, null, 45))).toBe(false);
});

// ---- Stacks (spec §2.6, §4.4)

test("Finish's stacks are the prepared ones plus this workout", () => {
  const stacks: Stack[] = [1, 2, 3, 4, 5].map((day) => ({
    session_id: `old-${day}`,
    date: `2026-12-0${day}`,
    workout_name: "Day B",
    blocks: [false, true],
  }));
  let state = begin(rdlWorkout(marks("62.500", "75.000"), {}, { stacks }, 2));
  expect(finishedStacks(state)).toEqual(stacks); // nothing logged: no stack

  state = lift(state, "a", "80.000", 6, T0 + MIN);
  state = lift(skipRest(state, T0 + 2 * MIN), "b", "70.000", 8, T0 + 3 * MIN);
  const date = new Intl.DateTimeFormat("en-CA").format(T0);
  const mine = { session_id: "s-1", date, workout_name: "Day A", blocks: [true, false] };
  expect(finishedStacks(state)).toEqual([...stacks, mine]);

  // A prepared workout that already has this one: it is replaced, not added again.
  const kept = [stacks[0]!, { ...mine, blocks: [] }];
  const again = { ...state, prepared: { ...state.prepared, stacks: kept } };
  expect(finishedStacks(again)).toEqual([stacks[0], mine]);
});

// ---- Folding a finished workout into a prepared one

test("folding adds the workout's marks, totals and stack, in the order done", () => {
  const base = rdlWorkout(marks("62.500", "75.000"), {}, { stacks: [] });
  let one = lift(begin(base, "s-1"), "a", "80.000", 6, T0 + MIN);
  one = reduce(one, { type: "FINISH" }, T0 + 2 * MIN);
  let two = lift(begin(base, "s-2", T0 + DAY), "b", "90.000", 5, T0 + DAY + MIN);
  two = reduce(two, { type: "FINISH" }, T0 + DAY + 2 * MIN);

  const folded = withFolds(base, [foldOf(two), foldOf(one)]);
  expect(folded).toEqual(withFolds(withFolds(base, [foldOf(one)]), [foldOf(two)]));
  expect(folded.items[0]!.marks).toEqual({ ...marks("62.500", "90.000"), reps: 6, sessions: 5 });
  expect(folded.totals).toEqual({ workouts: 42, sets: 702, volume_kg: "5930.000" });
  expect(folded.stacks.map((s) => s.session_id)).toEqual(["s-1", "s-2"]);
  expect(withFolds(base, [])).toBe(base);

  // Totals not known: only the stack goes in.
  const unknown = { ...base, totals: null };
  expect(withFolds(unknown, [foldOf(one)])).toEqual({ ...unknown, stacks: [foldOf(one).stack] });
});

test("folding keeps the last five stacks and updates substitutes and group members", () => {
  const old: Stack[] = [1, 2, 3, 4, 5].map((day) => ({
    session_id: `old-${day}`,
    date: `2026-12-0${day}`,
    workout_name: "Day B",
    blocks: [false],
  }));
  const base = rdlWorkout(
    marks("62.500", "75.000"),
    {
      substitutes: [
        substitute("good_morning", "Good morning"),
        substitute("front_squat", "Front squat"),
      ],
      substitute_marks: { good_morning: marks("40.000", "40.000") },
    },
    { stacks: old },
  );
  // A prepared item the workout no longer has keeps its marks.
  const stale = preparedItem("i-gone", "deadlift", "Deadlift", {
    marks: marks("100.000", "100.000"),
  });
  const withStale = { ...base, items: [...base.items, stale] };
  let state = reduce(begin(base), swapTo("i-rdl", "good_morning", base), T0);
  state = reduce(lift(state, "a", "50.000", 8, T0 + MIN), { type: "FINISH" }, T0 + 2 * MIN);

  const folded = withFolds(withStale, [foldOf(state)]);
  const ids = folded.stacks.map((s) => s.session_id);
  expect(ids).toEqual(["old-2", "old-3", "old-4", "old-5", "s-1"]);
  expect(folded.items[0]!.marks).toEqual(base.items[0]!.marks); // not done today
  expect(folded.items[0]!.substitute_marks).toEqual({
    good_morning: { ...marks("40.000", "50.000"), reps: 8, sessions: 4 },
  });
  expect(folded.items[1]).toEqual(stale);

  let round = lift(begin(superset()), "a1", "80.000", 6, T0 + MIN);
  round = reduce(round, { type: "FINISH" }, T0 + 2 * MIN);
  const group = withFolds(superset(), [foldOf(round)]);
  expect(group.items[0]!.marks).toMatchObject({ left_kg: "80.000", sessions: 4 });
  expect(group.items[1]!.marks).toEqual(superset().items[1]!.marks);
});

test("sets without weight or reps count as sets, not as weight lifted, as on the server", () => {
  // Never started (no START): the workout's time is taken from its record instead.
  const two = rdlWorkout(null, {}, {}, 2);
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: two });
  state = lift(state, "a", null, 8, T0 + MIN);
  state = lift(skipRest(state, T0 + 2 * MIN), "b", "60.000", 0, T0 + 3 * MIN);
  expect(state.status).toBe("finished");

  const fold = foldOf(state);
  expect(fold).toMatchObject({ startedAt: state.sessionUpdatedAt, sets: 2, volumeKg: "0.000" });
  expect(fold.stack!.blocks).toEqual([false, false]);
  expect(withFolds(rdlWorkout(null), [fold]).totals).toEqual({
    workouts: 41,
    sets: 702,
    volume_kg: "5000.000",
  });

  // Every set removed: no working set, so no workout and no stack.
  const none = ["a", "b"].reduce(
    (s, setId) => reduce(s, { type: "SET_REMOVE", setId }, T0 + 4 * MIN),
    state,
  );
  expect(foldOf(none).stack).toBeNull();
  expect(withFolds(rdlWorkout(null), [foldOf(none)]).totals).toEqual(TOTALS);
});

test("a lift missing from the library still has plates, on the 10 kg ladder", () => {
  const missing = rdlWorkout(marks("62.500", "75.000"), { exercise: null });
  const state = lift(begin(missing), "a", "80.000", 6, T0 + MIN);
  expect(sinceLastRest(state, "kg").plates).toEqual([weightPlate(80, RDL, "Romanian deadlift")]);
});

test("a prepared workout without sections or items folds into totals only", () => {
  const done = reduce(
    lift(begin(rdlWorkout(marks("62.500", "75.000"))), "a", "80.000", 6, T0 + MIN),
    { type: "FINISH" },
    T0 + 2 * MIN,
  );
  const base = rdlWorkout(marks("62.500", "75.000"));
  const workout = base.session_template.workout;
  const bare = (sections: typeof workout.sections) => ({
    ...base,
    session_template: { ...base.session_template, workout: { ...workout, sections } },
  });
  for (const shape of [bare(undefined), bare([{ id: "s-main", name: "Main" }])]) {
    const folded = withFolds(shape, [foldOf(done)]);
    expect(folded.items[0]!.marks).toEqual(base.items[0]!.marks);
    expect(folded.totals!.workouts).toBe(41);
  }
});

// ---- Kept prepared workouts (Review Focus 1)

describe("kept prepared workouts", () => {
  const PLAN = "plan-1";
  const answer = rdlWorkout(marks("62.500", "75.000"));
  const offline = () => {
    throw new TypeError("Failed to fetch");
  };

  beforeEach(() => {
    setQueryClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  });

  const freshClient = () =>
    setQueryClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));

  /** Start from the prepared workout (kept or fresh), log each weight × 6, saving every step. */
  async function workOut(sessionId: string, kgs: string[], at: number): Promise<WorkoutState> {
    let state = begin(await preparedWorkout(PLAN, "w-a"), sessionId, at);
    await saveChange(null, state);
    for (const [i, kg] of kgs.entries()) {
      const before = state;
      state = lift(state, `${sessionId}-${i}`, kg, 6, at + (i + 1) * MIN);
      if (state.phase === "rest") state = skipRest(state, at + (i + 1) * MIN + 30_000);
      await saveChange(before, state);
    }
    return state;
  }

  async function keepAnswer() {
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(answer) });
    await preparedWorkout(PLAN, "w-a"); // Today prepared it ahead
    freshClient();
    stubFetch({ "POST /api/v1/workouts/prepare": offline });
  }

  test("after two workouts without signal the second starts from the first's marks", async () => {
    await keepAnswer();

    const first = await workOut("s-1", ["80.000", "80.000", "80.000"], T0);
    expect(first.status).toBe("finished");
    expect(sessionReward(first, "kg").plates).toEqual([weightPlate(80)]);

    const kept = await preparedWorkout(PLAN, "w-a");
    expect(kept.items[0]!.marks).toEqual({ ...marks("62.500", "80.000"), reps: 6, sessions: 4 });
    expect(kept.totals).toEqual({ workouts: 41, sets: 703, volume_kg: "6440.000" });
    expect(kept.stacks.map((s) => s.session_id)).toEqual(["s-1"]);

    const next = begin(kept, "s-2", T0 + DAY);
    expect(liftPlate(next, step(next), "kg")).toMatchObject({ kind: "next", goal: { next: 90 } });
    const second = await workOut("s-2", ["80.000", "85.000", "85.000"], T0 + DAY);
    expect(sessionReward(second, "kg").plates).toEqual([]); // the 80 is already won
    expect(sessionReward(second, "kg").records).toEqual(["s-2-1"]);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals!.workouts).toBe(42);
  });

  test("folding twice counts once; a fix folds the fixed workout instead", async () => {
    await keepAnswer();
    let done = await workOut("s-1", ["80.000", "80.000", "80.000"], T0);
    await foldSaved(null, null, done, false);
    await foldSaved(null, null, done, false);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals).toEqual({
      workouts: 41,
      sets: 703,
      volume_kg: "6440.000",
    });

    // 80 corrected to 70 on every set: the 80 is gone (ADR row 17).
    for (const id of ["s-1-0", "s-1-1", "s-1-2"]) {
      const before = done;
      done = reduce(done, { type: "SET_EDIT", setId: id, values: { kg: "70.000" } }, T0 + DAY);
      await saveChange(before, done);
    }
    expect(sessionReward(done, "kg").plates).toEqual([]);
    const fixed = (await cachedPrepared(PLAN, "w-a"))!;
    expect(fixed.items[0]!.marks).toEqual({ ...marks("62.500", "75.000"), reps: 6, sessions: 4 });
    expect(fixed.totals).toEqual({ workouts: 41, sets: 703, volume_kg: "6260.000" });
  });

  test("a reopened workout leaves the kept totals until it is finished again", async () => {
    await keepAnswer();
    const done = await workOut("s-1", ["80.000", "80.000", "80.000"], T0);
    const reopened = reduce(done, { type: "ADD_SET", setKey: "extra" }, T0 + 10 * MIN);
    expect(reopened.status).toBe("active");
    await saveChange(done, reopened);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals!.workouts).toBe(40);

    const again = lift(reopened, "s-1-3", "80.000", 6, T0 + 11 * MIN);
    expect(again.status).toBe("finished");
    await saveChange(reopened, again);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals).toMatchObject({ workouts: 41, sets: 704 });
  });

  test("a prepare answer that overtakes the sync still has the plates", async () => {
    // Asked while the workout was going on; the answer stays fresh in memory for a minute.
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(answer) });
    const done = await workOut("s-1", ["80.000", "80.000", "80.000"], T0);
    stubFetch({ "POST /api/v1/workouts/prepare": offline });
    const inMemory = await preparedWorkout(PLAN, "w-a");
    expect(inMemory.items[0]!.marks!.left_kg).toBe("80.000");
    expect(inMemory.totals!.workouts).toBe(41);

    // A new answer from the server, which has not got the workout yet.
    freshClient();
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(answer) });
    const fresh = await preparedWorkout(PLAN, "w-a");
    expect(fresh).toEqual(inMemory);
    expect(await cachedPrepared(PLAN, "w-a")).toEqual(fresh);
    expect(sessionReward(done, "kg").plates).toEqual([weightPlate(80)]);

    // Once the server has it, its answer counts it, and the phone adds nothing.
    await serverHas(done);
    const counted = {
      ...withFolds(answer, [foldOf(done)]),
      stacks: [{ ...foldOf(done).stack!, date: "2026-12-07" }],
    };
    freshClient();
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(counted) });
    expect(await preparedWorkout(PLAN, "w-a")).toEqual(counted);
  });

  test("a workout begun on another device counts what was finished here and not sent yet", async () => {
    await keepAnswer();
    await workOut("s-1", ["80.000", "80.000", "80.000"], T0);
    const begun = begin(answer, "s-2", T0 + DAY);
    const row = toSessionUpsert(begun);
    stubFetch({
      "GET /api/v1/sessions/s-2": () => json({ ...row, sets: [] }),
      "GET /api/v1/sessions/s-2/prepared": () => json(answer),
    });
    const { prepared } = await loadWorkout("s-2");
    expect(prepared.items[0]!.marks!.left_kg).toBe("80.000");
    expect(prepared.totals!.workouts).toBe(41);
  });

  test("an answer asked before the sync but received after it still gets the workout", async () => {
    await keepAnswer();
    const done = await workOut("s-1", ["80.000", "80.000", "80.000"], T0);
    // The sync is accepted while a prepare request is on its way; its answer, worked out
    // before the server had the workout, arrives after: it neither lists nor counts it.
    freshClient();
    const old = onItsWay(answer);
    stubFetch({ "POST /api/v1/workouts/prepare": old.answer });
    const asked = preparedWorkout(PLAN, "w-a");
    await old.asked;
    await serverHas(done);
    old.arrive();

    const fresh = await asked;
    expect(fresh.totals!.workouts).toBe(41);
    expect(fresh.items[0]!.marks!.left_kg).toBe("80.000");
  });

  test("an answer with five newer stacks counts an older workout it does not list", async () => {
    await keepAnswer();
    const done = await workOut("s-1", ["80.000", "80.000", "80.000"], T0);
    await serverHas(done);
    // The server counts s-1, but five newer workouts fill its stacks.
    const newer: Stack[] = [8, 9, 10, 11, 12].map((day) => ({
      session_id: `new-${day}`,
      date: `2026-12-${String(day).padStart(2, "0")}`,
      workout_name: "Day B",
      blocks: [false],
    }));
    const counted = { ...withFolds(answer, [foldOf(done)]), stacks: newer };
    await cachePrepared(PLAN, "w-a", counted, await ask());

    const fixed = reduce(done, { type: "SET_EDIT", setId: "s-1-0", values: { reps: 5 } }, T0 + DAY);
    await saveChange(done, fixed);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals).toEqual(counted.totals);

    // Reopened and finished again, not sent yet: the server still has it as it was.
    const reopened = reduce(fixed, { type: "ADD_SET", setKey: "extra" }, T0 + DAY);
    await saveChange(fixed, reopened);
    const again = reduce(reopened, { type: "FINISH" }, T0 + DAY + MIN);
    await saveChange(reopened, again);
    await cachePrepared(PLAN, "w-a", counted, await ask(), await finishedWorkouts());
    expect((await cachedPrepared(PLAN, "w-a"))!.totals).toEqual(counted.totals);

    // An answer that lists fewer than five workouts and not this one does not count it.
    await cachePrepared(PLAN, "w-a", answer, await ask());
    await foldSaved(reopened, reopened, again, false);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals!.workouts).toBe(41);
  });

  // The kept answer does not list the workout. So one that was only fixed is not added to it, and
  // one that finished is. `from`: as last stored; `before`: as before this change, stored or not.
  const second = lift(begin(answer), "a", "80.000", 6, T0 + MIN);
  const going = lift(skipRest(second, T0 + MIN + 30_000), "b", "80.000", 6, T0 + 2 * MIN);
  const done = lift(skipRest(going, T0 + 2 * MIN + 30_000), "c", "80.000", 6, T0 + 3 * MIN);
  const fixed = reduce(done, { type: "SET_EDIT", setId: "a", values: { reps: 5 } }, T0 + DAY);
  const reopened = reduce(done, { type: "ADD_SET", setKey: "extra" }, T0 + DAY);
  test.each([
    { name: "finished now", from: going, before: going, after: done, sent: false, counted: true },
    { name: "finished now, sent already", from: going, before: going, after: done, sent: true, counted: true },
    { name: "fixed", from: done, before: done, after: fixed, sent: false, counted: false },
    { name: "fixed after its finish could not be stored", from: going, before: done, after: fixed, sent: false, counted: true },
    { name: "opened, not on the server", from: null, before: null, after: done, sent: false, counted: true },
    { name: "opened, on the server", from: null, before: null, after: done, sent: true, counted: false },
    { name: "fixed, never stored, not on the server", from: null, before: done, after: fixed, sent: false, counted: true },
    { name: "fixed, never stored, on the server", from: null, before: done, after: fixed, sent: true, counted: false },
    { name: "finished, never stored, on the server", from: null, before: going, after: done, sent: true, counted: true },
  ])("counted or not once saved: $name", async ({ from, before, after, sent, counted }) => {
    await keepAnswer();
    await saveSession(after);
    if (sent) await serverHas(after);

    await foldSaved(from, before, after, false);

    const { totals } = (await cachedPrepared(PLAN, "w-a"))!;
    expect(totals!.workouts).toBe(counted ? 41 : 40);
  });

  test.each([
    { name: "reopened: taken out", reopens: true, workouts: 40 },
    { name: "a change while it goes on: what is counted stays", reopens: false, workouts: 41 },
  ])("not finished once saved, $name", async ({ reopens, workouts }) => {
    await keepAnswer();
    await foldSaved(null, null, done, false);

    await foldSaved(done, done, reopened, reopens);

    expect((await cachedPrepared(PLAN, "w-a"))!.totals!.workouts).toBe(workouts);
  });

  test("a prepare asked while a finished workout is still being saved counts it", async () => {
    await keepAnswer();
    const begun = await workOut("s-1", ["80.000", "80.000"], T0);
    const done = lift(begun, "s-1-2", "80.000", 6, T0 + 5 * MIN);
    expect(done.status).toBe("finished");
    freshClient();
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(answer) });

    const saving = saveChange(begun, done); // not awaited: Finish and Today race
    const fresh = await preparedWorkout(PLAN, "w-a");
    await saving;
    expect(fresh.totals!.workouts).toBe(41);
    expect((await cachedPrepared(PLAN, "w-a"))!.totals!.workouts).toBe(41);
  });

  test("an old record finished offline shows no plate; after the sync the server's", async () => {
    const KEPT_PLAN = "00000000-0000-4000-8000-0000000000b1";
    await (await db()).put("prepared", keptPrepared as unknown as PreparedRecord);
    stubFetch({ "POST /api/v1/workouts/prepare": offline });

    const kept = await preparedWorkout(KEPT_PLAN, "w-a");
    expect(kept.totals).toBeNull();
    let state = begin(kept, "s-old");
    expect(liftPlate(state, step(state), "kg")).toMatchObject({ kind: "work" });
    await saveChange(null, state);
    for (const [i, id] of ["x1", "x2", "x3"].entries()) {
      const before = state;
      state = lift(state, id, "200.000", 5, T0 + (i + 1) * MIN);
      if (state.phase === "rest") state = skipRest(state, T0 + (i + 1) * MIN + 30_000);
      await saveChange(before, state);
    }
    expect(state.status).toBe("finished");
    expect(sessionReward(state, "kg")).toEqual({ ...NOTHING, blocks: [false, false, false] });

    // Folding leaves marks and totals alone while they are not known.
    const after = (await cachedPrepared(KEPT_PLAN, "w-a"))!;
    expect(after.totals).toBeNull();
    expect(after.items[0]!.marks).toBeNull();
    expect(after.stacks.map((s) => s.session_id)).toEqual(["s-old"]);

    // Sent; the server's answer brings what was won.
    await serverHas(state);
    const server: PreparedWorkout = {
      ...readPrepared(keptPrepared.prepared),
      totals: { workouts: 12, sets: 150, volume_kg: "30000.000" },
      stacks: [{ ...foldOf(state).stack!, blocks: [true, false, false] }],
    };
    server.items = server.items.map((item) => ({ ...item, marks: marks("150.000", "200.000") }));
    freshClient();
    stubFetch({ "POST /api/v1/workouts/prepare": () => json(server) });
    const fresh = await preparedWorkout(KEPT_PLAN, "w-a");
    expect(fresh).toEqual(server);
    const next = begin(fresh, "s-next");
    expect(liftPlate(next, step(next), "kg")).toEqual({
      kind: "next",
      goal: weightGoal(marks("150.000", "200.000"), "barbell", "kg"),
    });
  });
});
