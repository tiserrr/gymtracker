// Searching the phone's list of all exercises, and making one without it. Invented data.
import {
  exerciseItem,
  listedExercise,
  prepared,
  preparedItem,
  substitute,
} from "../../test/workoutFixtures";
import { fromPrepared, searchExercises } from "./exerciseList";

const names = (found: { name: string }[]) => found.map((e) => e.name);

const list = [
  listedExercise("barbell_row", "Barbell row", { primary_muscles: ["middle back"], secondary_muscles: ["biceps"] }),
  listedExercise("biceps_curl", "Biceps curl", { primary_muscles: ["biceps"] }),
  listedExercise("crow_pose", "Crow pose"),
  listedExercise("lat_pulldown", "Wide-grip lat pulldown", { aliases: ["Lat machine"], primary_muscles: ["lats"] }),
  listedExercise("rdl", "Romanian deadlift", { aliases: ["RDL", "Stiff-leg hinge"] }),
  listedExercise("row", "Row", { primary_muscles: ["middle back"] }),
  listedExercise("row_machine", "Row machine", { primary_muscles: ["middle back"] }),
];

test("finds the start of any word in a name or another name, whatever the case", () => {
  expect(names(searchExercises(list, "row", null))).not.toContain("Crow pose");
  expect(names(searchExercises(list, "LAT PULL", null))).toEqual(["Wide-grip lat pulldown"]);
  expect(names(searchExercises(list, "grip", null))).toEqual(["Wide-grip lat pulldown"]);
  expect(names(searchExercises(list, " rdl ", null))).toEqual(["Romanian deadlift"]);
  expect(names(searchExercises(list, "hinge", null))).toEqual(["Romanian deadlift"]);
  expect(searchExercises(list, "row squat", null)).toEqual([]); // every word must be there
  expect(searchExercises(list, "???", null)).toEqual([]); // nothing to look for
});

test.each([
  ["pull up", ["Pull-Up", "Wide pullups"]],
  ["pullup", ["Pull-Up", "Wide pullups"]],
  ["farmers walk", ["Farmer's walk"]],
  ["farmer’s", ["Farmer's walk"]],
  ["ullup", []], // still from the start of a word
])("a name written together, apart or with an apostrophe: %s", (typed, found) => {
  const spelled = ["Wide pullups", "Pull-Up", "Farmer's walk"].map((name) => listedExercise(name, name));
  expect(names(searchExercises(spelled, typed, null))).toEqual(found);
});

test("exact names first, then names that start with it, then the rest, each by name", () => {
  const shuffled = [...list].reverse();
  expect(names(searchExercises(shuffled, "row", null))).toEqual(["Row", "Row machine", "Barbell row"]);
});

test("a muscle matches main and other muscles; together with words both must match", () => {
  expect(names(searchExercises(list, "", "biceps"))).toEqual(["Barbell row", "Biceps curl"]);
  expect(names(searchExercises(list, "row", "biceps"))).toEqual(["Barbell row"]);
  expect(names(searchExercises(list, "curl", "lats"))).toEqual([]);
});

test("without words and muscle all are listed by name, 50 at most", () => {
  expect(names(searchExercises([...list].reverse(), "", null))).toEqual(names(list).sort());
  const many = Array.from({ length: 60 }, (_, n) => listedExercise(`e-${n}`, `Exercise ${n}`));
  expect(searchExercises(many, "exercise", null)).toHaveLength(50);
});

describe("without the list, from the prepared workouts", () => {
  const marks = {
    start_kg: "40.000",
    left_kg: "50.000",
    right_kg: "50.000",
    reps: 8,
    seconds: null,
    meters: null,
    sessions: 2,
  };
  const last = { date: "2026-12-07", sets: [] };
  const bench = (extra: Parameters<typeof preparedItem>[3] = {}) =>
    prepared(
      [exerciseItem("i", "bench", [])],
      [preparedItem("i", "bench", "Bench press", extra)],
    );

  test("lists the planned ones and their substitutes, each once, by name", () => {
    const one = bench({ last, marks, substitutes: [substitute("dips", "Dips"), substitute("arnold", "Arnold press")] });
    const two = prepared(
      [exerciseItem("j", "dips", [])],
      [preparedItem("j", "dips", "Dips", { step_kg: "1.250", substitutes: [substitute("bench", "Bench press")] })],
    );

    const found = fromPrepared([one, two]);

    expect(names(found)).toEqual(["Arnold press", "Bench press", "Dips"]);
    const [arnold, own, dips] = found;
    expect(own!.done).toEqual({ last, marks, held: null });
    expect(own!.aliases).toEqual([]);
    expect(dips!.step_kg).toBe("1.250"); // as planned, not as a substitute
    expect(arnold!.done).toBeNull();
  });

  test("a held one says why, also a substitute, which has bests but no last time", () => {
    const painful = bench({
      marks,
      suggestion: { reason: "hold_pain", sets: [] },
      substitutes: [{ ...substitute("dips", "Dips"), held: "pain" }],
      substitute_marks: { dips: marks },
    });
    const [own, dips] = fromPrepared([painful]);
    expect(own!.done!.held).toBe("pain");
    expect(dips!.done).toEqual({ last: null, marks, held: "pain" });
    const lighter = bench({ marks, suggestion: { reason: "deload", sets: [] } });
    expect(fromPrepared([lighter])[0]!.done!.held).toBe("deload");
  });

  test("a substitute's weight step goes by its equipment when the user's steps are known", () => {
    const one = bench({ substitutes: [{ ...substitute("db", "Dumbbell press"), equipment: "dumbbell" }] });
    const steps = { barbell: 2.5, dumbbell: 2, machine: 5, cable: 5, kettlebell: 4, other: 1 };
    const step = (found: ReturnType<typeof fromPrepared>) => found.find((e) => e.slug === "db")!.step_kg;
    expect(step(fromPrepared([one], steps))).toBe("2.000");
    expect(step(fromPrepared([one]))).toBe("2.500"); // as the planned one, like a swap before
  });

  test("an exercise no longer in the library is left out", () => {
    expect(fromPrepared([bench({ exercise: null })])).toEqual([]);
  });
});
