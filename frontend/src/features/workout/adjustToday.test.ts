import {
  exerciseItem,
  exerciseSummary,
  listedExercise,
  prepared,
  preparedItem,
  repsSet,
} from "../../test/workoutFixtures";
import { adjustRows, allOff, bodyParts, partsOf, togglePart } from "./adjustToday";
import {
  createWorkout,
  currentStep,
  isOut,
  type PreparedWorkout,
  reduce,
  timeLeftS,
  withAdjustments,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

const LIFTS: [string, string, string[]][] = [
  ["i-squat", "squat", ["quadriceps"]],
  ["i-press", "shoulder_press", ["shoulders"]],
  ["i-dead", "deadlift", ["hamstrings", "lower back"]],
  ["i-plank", "plank", ["abdominals"]],
];
const summary = (slug: string, primary_muscles: string[]) => ({
  ...exerciseSummary(slug, slug),
  primary_muscles,
});

/** A warm-up section of two moves (for the legs, too), then the lifts, of two sets each. */
function workout(): PreparedWorkout {
  const base = prepared(
    LIFTS.map(([id, slug]) => exerciseItem(id, slug, [repsSet(`${id}-1`, 60), repsSet(`${id}-2`, 60)])),
    [
      ...LIFTS.map(([id, slug, muscles]) => preparedItem(id, slug, slug, { exercise: summary(slug, muscles) })),
      ...["w1", "w2"].map((id) => preparedItem(id, "leg_swing", "Leg swing", { exercise: summary("leg_swing", ["hamstrings"]) })),
    ],
  );
  const moves = ["w1", "w2"].map((id) =>
    exerciseItem(id, "leg_swing", [repsSet(`${id}-1`, 0, { weight_kg: null })]),
  );
  base.session_template.workout.sections!.unshift({ id: "s-warm", name: "Warm-up", items: moves });
  return base;
}
const NONE = { off: [], swaps: {}, added: [] };

function start(...events: WorkoutEvent[]): WorkoutState {
  let now = T0;
  const created = createWorkout({ sessionId: "s", planId: "plan-1", prepared: workout() });
  return [{ type: "START" } as const, ...events].reduce<WorkoutState>(
    (state, event) => reduce(state, event, (now += 1_000)),
    created,
  );
}
const SKIP_WARMUP: WorkoutEvent[] = ["w1", "w2"].map((itemId) => ({ type: "SKIP_ITEM", itemId }));
const LOG = (setId: string): WorkoutEvent[] => [{ type: "SET_DONE", setId }, { type: "REST_SKIP" }];
const adjust = (off: string[], extra = {}): WorkoutEvent => ({
  type: "ADJUST_TODAY",
  adjustments: { ...NONE, off, ...extra },
});
const offIn = (state: WorkoutState) =>
  state.blocks.flatMap((b) => b.members.filter((m) => m.skipped).map((m) => m.itemId));

test.each([
  ["legs", ["quadriceps", "hamstrings", "glutes", "calves", "adductors", "abductors"]],
  ["back", ["lats", "middle back", "lower back", "traps"]],
  ["chest", ["chest"]],
  ["shoulders", ["shoulders", "neck"]],
  ["arms", ["biceps", "triceps", "forearms"]],
  ["core", ["abdominals"]],
])("the main muscles of %s", (part, muscles) => {
  for (const muscle of muscles) expect(partsOf([muscle])).toEqual([part]);
});

test("another muscle, or none, is in no part; main muscles in two parts are in both", () => {
  expect(partsOf(["heart"])).toEqual([]);
  expect(partsOf([])).toEqual([]);
  expect(partsOf(["lower back", "hamstrings"])).toEqual(["legs", "back"]);
});

test("the parts of today, in a fixed order; the warm-up is in none", () => {
  expect(bodyParts(start())).toEqual([
    { part: "legs", itemIds: ["i-squat", "i-dead"] },
    { part: "back", itemIds: ["i-dead"] },
    { part: "shoulders", itemIds: ["i-press"] },
    { part: "core", itemIds: ["i-plank"] },
  ]);
});

test("a finished exercise is in no part, so leaving out its part does not mark it skipped", () => {
  const state = start(...SKIP_WARMUP, ...LOG("a"), ...LOG("b"));
  expect(bodyParts(state)[0]).toEqual({ part: "legs", itemIds: ["i-dead"] });
  expect(offIn(withAdjustments(state, { ...NONE, off: ["i-squat", "i-dead"] }))).toEqual(["i-dead"]);
});

test("a part is on only when all its exercises are off; tapping it again brings them back", () => {
  const legs = ["i-squat", "i-dead"];
  expect(allOff(["i-squat"], legs)).toBe(false);
  const off = togglePart(["i-squat", "i-plank"], legs);
  expect(off.sort()).toEqual(["i-dead", "i-plank", "i-squat"]);
  expect(togglePart(off, legs)).toEqual(["i-plank"]);
});

test("a row per exercise; the warm-up section is one", () => {
  const rows = adjustRows(start());
  expect(rows.map((r) => [r.kind, r.key])).toEqual([
    ["warmup", "s-warm"],
    ...LIFTS.map(([id]) => ["exercise", id]),
  ]);
  expect(rows[0]).toMatchObject({ name: "Warm-up", over: false });
});

test("ADJUST_TODAY with everything of legs off starts at the first exercise left", () => {
  const state = start(...SKIP_WARMUP, adjust(["w1", "w2", "i-squat", "i-dead"]));
  expect(currentStep(state)).toMatchObject({ slug: "shoulder_press", number: 1 });
  expect(state.blocks.filter(isOut).map((b) => b.id)).toEqual(["w1", "w2", "i-squat", "i-dead"]);
});

test("turning off a started exercise keeps its logged sets", () => {
  const state = start(...SKIP_WARMUP, ...LOG("a"), adjust(["w1", "w2", "i-squat"]));
  expect(currentStep(state)!.slug).toBe("shoulder_press");
  expect(state.sets.a).toMatchObject({ slug: "squat", removed: false });
});

test("turning an exercise off and another on is one change: it does not finish in between", () => {
  const only = ["w1", "w2", "i-press", "i-dead", "i-plank"];
  const state = start(adjust(only), ...LOG("a"));
  const other = reduce(state, adjust(["w1", "w2", "i-squat", "i-dead", "i-plank"]), T0 + 60_000);
  expect(other).toMatchObject({ status: "active", phase: "lift" });
  expect(currentStep(other)!.slug).toBe("shoulder_press");
});

test("with nothing left to do it finishes, or is empty if no set counts", () => {
  const all = ["w1", "w2", ...LIFTS.map(([id]) => id)];
  expect(start(...SKIP_WARMUP, ...LOG("a"), adjust(all))).toMatchObject({ status: "finished" });
  expect(start(adjust(all))).toMatchObject({ status: "active", phase: "empty" });
});

test("Done without a change changes nothing", () => {
  const state = start({ type: "SKIP_ITEM", itemId: "i-dead" });
  expect(reduce(state, adjust(["i-dead"]), T0 + 60_000)).toBe(state);
});

test("swaps and added ones come with it; one added and turned off again is not there", () => {
  const choice = { exercise: listedExercise("curl", "Curl"), eachSide: false };
  const added = [
    { itemId: "new-1", choice, sets: 2 },
    { itemId: "new-2", choice, sets: 2 },
  ];
  const swaps = { "i-press": { exercise: listedExercise("dip", "Dip"), eachSide: false } };
  const state = start(adjust(["new-2"], { added, swaps }));
  expect(state.blocks.map((b) => b.id)).not.toContain("new-2");
  expect(state.blocks.at(-1)!.members[0]).toMatchObject({ itemId: "new-1", name: "Curl" });
  expect(state.blocks.find((b) => b.id === "i-press")!.members[0]!.slug).toBe("dip");
});

test("the time goes by what is left", () => {
  const base = workout();
  base.prediction = { total_s: 600, by_item: { "i-squat": 300, "i-press": 300 }, by_section: {} };
  const created = createWorkout({ sessionId: "s", planId: "plan-1", prepared: base });
  expect(timeLeftS(withAdjustments(created, { ...NONE, off: ["i-squat"] }))).toBe(300);
});
