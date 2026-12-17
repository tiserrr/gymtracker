// Names inside a sentence on Lift: "superset with lateral raise" (picture lift-superset-phone),
// and what comes after a rest (pictures rest-phone, rest-won-phone).
import i18n from "../../i18n";
import { benchWorkout } from "../../test/workoutFixtures";
import { inSentence, thenLine } from "./format";
import { createWorkout, currentStep, type StepView } from "./workoutMachine";

test.each([
  ["Lateral raise", "lateral raise"],
  ["EZ-bar curl", "EZ-bar curl"],
  ["Жим лежачи", "жим лежачи"],
  ["", ""],
])("inSentence(%j) is %j", (name, expected) => {
  expect(inSentence(name)).toBe(expected);
});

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
      "Then shoulder press, 16 kg × 14",
    );
  });
});
