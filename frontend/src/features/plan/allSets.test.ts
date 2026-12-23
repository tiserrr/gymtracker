// The steppers of the exercise sheet: one change to every set of an exercise.
import { exerciseItem, repsSet } from "../../test/workoutFixtures";
import {
  DIFFERENT,
  setHighestReps,
  setLowestReps,
  setMetres,
  setRest,
  setSeconds,
  setSetCount,
  setStartingWeight,
  shared,
} from "./allSets";
import { applyOps, type ExerciseItem, findItem, type PlanDocument, type PlanOp } from "./ops";

const planOf = (sets: ExerciseItem["sets"]): PlanDocument => ({
  name: "Invented plan",
  notes: "",
  schedule: "weekdays",
  workouts: [
    {
      id: "w-1",
      name: "Day A",
      notes: "",
      weekday: 0,
      sections: [{ id: "s-1", name: null, items: [exerciseItem("i-1", "bench_press", sets)] }],
    },
  ],
});
const three = () => planOf([repsSet("p1", 90), repsSet("p2", 90), repsSet("p3", 90)]);
const setsAfter = (doc: PlanDocument, ops: PlanOp[]) =>
  (findItem(applyOps(doc, ops), "i-1")!.item as ExerciseItem).sets;

test("sets are added like the last one and taken from the end", () => {
  const more = setsAfter(three(), setSetCount(three(), "i-1", 5));
  expect(more).toHaveLength(5);
  expect(more[4]).toMatchObject({ rest_s: 90, weight_kg: "50.000" });
  expect(new Set(more.map((s) => s.id)).size).toBe(5);
  expect(setsAfter(three(), setSetCount(three(), "i-1", 1)).map((s) => s.id)).toEqual(["p1"]);
  // At least one set stays.
  expect(setsAfter(three(), setSetCount(three(), "i-1", 0))).toHaveLength(1);
});

test("lowest above highest raises the highest, highest below lowest lowers the lowest", () => {
  const targets = (ops: PlanOp[]) => setsAfter(three(), ops).map((s) => s.target);
  expect(targets(setLowestReps(three(), "i-1", 9))).toEqual(
    Array(3).fill({ kind: "reps", min: 9, max: 10 }),
  );
  expect(targets(setLowestReps(three(), "i-1", 12))).toEqual(
    Array(3).fill({ kind: "reps", min: 12, max: 12 }),
  );
  expect(targets(setHighestReps(three(), "i-1", 6))).toEqual(
    Array(3).fill({ kind: "reps", min: 6, max: 6 }),
  );
});

test("weight and rest change every set, and nothing is sent when nothing changes", () => {
  expect(setsAfter(three(), setStartingWeight(three(), "i-1", "52.500")).map((s) => s.weight_kg)).toEqual(
    ["52.500", "52.500", "52.500"],
  );
  expect(setsAfter(three(), setStartingWeight(three(), "i-1", null))[0]!.weight_kg).toBeNull();
  expect(setsAfter(three(), setRest(three(), "i-1", 105)).map((s) => s.rest_s)).toEqual([105, 105, 105]);
  expect(setStartingWeight(three(), "i-1", "50.000")).toEqual([]);
  expect(setRest(three(), "i-1", 90)).toEqual([]);
});

test("seconds keep the width of their range; metres are one figure", () => {
  const timed = planOf([
    repsSet("t1", 30, { target: { kind: "time", min_s: 30, max_s: 40 }, weight_kg: null }),
  ]);
  expect(setsAfter(timed, setSeconds(timed, "i-1", 45))[0]!.target).toEqual({
    kind: "time", min_s: 35, max_s: 45,
  });
  expect(setsAfter(timed, setSeconds(timed, "i-1", 5))[0]!.target).toEqual({
    kind: "time", min_s: 1, max_s: 5,
  });
  const walk = planOf([
    repsSet("d1", 30, { target: { kind: "distance", meters: 250, estimated_s: null }, weight_kg: null }),
  ]);
  expect(setsAfter(walk, setMetres(walk, "i-1", 300))[0]!.target).toMatchObject({ meters: 300 });
});

test("an exercise that is gone gives no ops", () => {
  expect(setSetCount(three(), "gone", 4)).toEqual([]);
  expect(setLowestReps(three(), "gone", 4)).toEqual([]);
  expect(setStartingWeight(three(), "gone", null)).toEqual([]);
});

test("a figure the sets do not share is said to be different", () => {
  expect(shared([8, 8, 8])).toBe(8);
  expect(shared([null, null])).toBeNull();
  expect(shared([8, 10])).toBe(DIFFERENT);
  expect(shared([])).toBeNull();
});

test("an exercise of a superset has one target and weight for all its rounds", () => {
  const plan = three();
  plan.workouts![0]!.sections![0]!.items!.push({
    type: "group",
    id: "g-1",
    kind: "superset",
    rounds: 3,
    rest_after_round_s: 60,
    members: ["m-1", "m-2"].map((id) => ({
      id, exercise: id, target: { kind: "reps", min: 8, max: 10 }, weight_kg: null, side: null, cues: "",
    })),
  });
  const member = (ops: PlanOp[]) => {
    const group = findItem(applyOps(plan, ops), "g-1")!.item;
    return group.type === "group" ? group.members[1]! : null;
  };
  expect(member(setLowestReps(plan, "m-2", 11))!.target).toEqual({ kind: "reps", min: 11, max: 11 });
  expect(member(setStartingWeight(plan, "m-2", "8.000"))!.weight_kg).toBe("8.000");
  // Its number of sets is the superset's rounds.
  expect(setSetCount(plan, "m-2", 4)).toEqual([]);
});
