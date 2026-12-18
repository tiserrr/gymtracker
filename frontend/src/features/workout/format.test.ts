// The lines on Lift and Rest that name an exercise: "superset with Lateral raise", "Then
// Shoulder press, 16 kg × 14". Names are shown exactly as stored, never with their case
// changed (controller ruling R9): lowercasing would break "Romanian" or "EZ-bar".
import i18n from "../../i18n";
import { benchWorkout } from "../../test/workoutFixtures";
import { liftLine, thenLine } from "./format";
import { createWorkout, currentStep, type StepView } from "./workoutMachine";

describe("thenLine", () => {
  const t = i18n.t;
  const step = (values: Partial<StepView["values"]>, name = "Bench press"): StepView => {
    const bench = currentStep(
      createWorkout({ sessionId: "s-1", planId: "p-1", prepared: benchWorkout() }),
    )!;
    return { ...bench, name, values: { ...bench.values, ...values } };
  };

  test("the same exercise: only the figures", () => {
    expect(thenLine(t, step({ kg: "75.000", reps: 8 }), "kg", false)).toBe("Then 75 kg × 8");
    expect(thenLine(t, step({ kg: null, reps: 12 }), "kg", false)).toBe("Then 12 reps");
  });

  test("another exercise: its name in the sentence, then the figures", () => {
    expect(thenLine(t, step({ kg: "16.000", reps: 14 }, "Shoulder press"), "kg", true)).toBe(
      "Then Shoulder press, 16 kg × 14",
    );
  });

  test.each(["Dumbbell Bench Press", "Romanian deadlift", "EZ-bar curl", "Жим лежачи"])(
    "%j keeps its case",
    (name) => {
      expect(thenLine(t, step({ kg: "16.000", reps: 14 }, name), "kg", true)).toBe(
        `Then ${name}, 16 kg × 14`,
      );
    },
  );
});

describe("liftLine", () => {
  const t = i18n.t;
  const bench = (): StepView =>
    currentStep(createWorkout({ sessionId: "s-1", planId: "p-1", prepared: benchWorkout() }))!;

  test.each(["Dumbbell Bench Press", "Romanian deadlift", "Жим лежачи"])(
    "a superset partner %j keeps its case",
    (name) => {
      expect(liftLine(t, bench(), [name])).toMatch(new RegExp(`, superset with ${name}$`));
    },
  );
});
