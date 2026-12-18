import cases from "../../../fixtures/plate-cases.json";
import { addSession, type Marks, type SetFact } from "./bests";
import {
  lifted, milestoneGoal, milestonesBetween, weightGoal, weightPlatesBetween, weightPlatesWon,
} from "./plates";
import { toDisplay, type Units } from "./units";

function marksOf(sessions: { kg: string | null; reps: number | null; side: "left" | "right" | null }[][]): Marks {
  let marks: Marks = { start_kg: null, left_kg: null, right_kg: null, reps: null, seconds: null, meters: null, sessions: 0 };
  for (const session of sessions) {
    const sets: SetFact[] = session.map((row, i) => ({ id: `${i}`, seconds: null, meters: null, ...row }));
    marks = addSession(marks, sets);
  }
  return marks;
}

describe("weight plates, the shared cases", () => {
  test.each(cases.weight)("$name", (testCase) => {
    const units = testCase.units as Units;
    const marks = marksOf(testCase.sessions as never);
    const lower = marks.left_kg === null || marks.right_kg === null ? null : String(Math.min(Number(marks.left_kg), Number(marks.right_kg)));
    expect(marks.start_kg === null ? null : toDisplay(marks.start_kg, units)).toBe(testCase.start === null ? null : Number(testCase.start));
    expect(lower === null ? null : toDisplay(lower, units)).toBe(testCase.best === null ? null : Number(testCase.best));
    const goal = weightGoal(marks, testCase.equipment, units);
    if (testCase.next === null) {
      expect(goal).toBeNull();
      expect(testCase.to_go).toBeNull();
      return;
    }
    expect(goal).not.toBeNull();
    expect(goal).toEqual({
      family: "weight",
      next: Number(testCase.next),
      base: Number(testCase.base),
      now: Number(testCase.best),
      fraction: Number(testCase.fraction),
      toGo: Number(testCase.to_go),
    });
    expect(weightPlatesWon(marks, testCase.equipment, units)).toEqual(testCase.won.map(Number));
  });
});

describe("milestones, the shared cases", () => {
  test.each(cases.milestones)("$name", (testCase) => {
    const family = testCase.family as "workouts" | "lifted";
    const value = Number(testCase.value);
    expect(milestonesBetween(family, -1, value)).toEqual(testCase.won.map(Number));
    const goal = milestoneGoal(family, value);
    expect(goal).toEqual({
      family,
      next: Number(testCase.next),
      base: Math.max(0, ...testCase.won.map(Number)),
      now: value,
      fraction: Number(testCase.fraction),
      toGo: Number(testCase.to_go),
    });
  });
});

describe("weight lifted, the shared cases", () => {
  test.each(cases.lifted)("$name", (testCase) => {
    expect(lifted(testCase.volume_kg, testCase.units as Units)).toBe(Number(testCase.value));
  });
});

describe("between two sessions", () => {
  const before = marksOf([[{ kg: "60", reps: 5, side: null }]]);
  const after = marksOf([[{ kg: "60", reps: 5, side: null }], [{ kg: "100", reps: 5, side: null }]]);

  test("the plates won are those above the old best", () => {
    expect(weightPlatesBetween(before, after, "barbell", "kg")).toEqual([70, 80, 90, 100]);
    expect(weightPlatesBetween(after, after, "barbell", "kg")).toEqual([]);
  });

  test("none without plates, and none before the lift has a start", () => {
    expect(weightPlatesBetween(before, after, "body only", "kg")).toEqual([]);
    const none = marksOf([[{ kg: null, reps: 12, side: null }]]);
    expect(weightPlatesBetween(none, after, "barbell", "kg")).toEqual([70, 80, 90, 100]);
    expect(weightPlatesBetween(none, none, "barbell", "kg")).toEqual([]);
    expect(weightGoal(none, "barbell", "kg")).toBeNull();
  });

  test("workouts and weight lifted", () => {
    expect(milestonesBetween("workouts", 4, 5)).toEqual([5]);
    expect(milestonesBetween("workouts", 5, 9)).toEqual([]);
    expect(milestonesBetween("workouts", 99, 151)).toEqual([100, 150]);
    expect(milestonesBetween("lifted", 24.9, 25.1)).toEqual([25]);
  });
});

describe("the ladders", () => {
  const goalFor = (equipment: string, units: Units, kg: string) =>
    weightGoal(marksOf([[{ kg, reps: 5, side: null }], [{ kg, reps: 5, side: null }]]), equipment, units)?.next;

  test("unheard-of equipment gets the 10 kg or 20 lb ladder", () => {
    expect(goalFor("unheard of", "kg", "60")).toBe(70);
    expect(goalFor("Barbell ", "lb", "60.000")).toBe(140);
    expect(goalFor("", "kg", "0.5")).toBe(10);
  });

  test("dumbbells and kettlebells", () => {
    expect(goalFor("dumbbell", "kg", "9.9")).toBe(10);
    expect(goalFor("dumbbell", "kg", "10")).toBe(15);
    expect(goalFor("kettlebell", "kg", "7")).toBe(8);
    expect(goalFor("kettlebells", "kg", "12")).toBe(15);
    expect(goalFor("dumbbell", "lb", "11.3")).toBe(25); // 24.9 lb
    expect(goalFor("dumbbell", "lb", "11.34")).toBe(35); // 25.0 lb
    expect(goalFor("dumbbell", "lb", "15.9")).toBe(45); // 35.1 lb
  });

  test.each(["body only", "bands", "foam roll", "medicine ball", "exercise ball", " Bands "])(
    "%s has no plates",
    (equipment) => {
      expect(goalFor(equipment, "kg", "10")).toBeUndefined();
    },
  );
});
