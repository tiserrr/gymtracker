import { incrementFor, warmupWeights } from "./warmup";

const increments = { barbell: 2.5, dumbbell: 2, machine: 5, cable: 2.5, kettlebell: 4, other: 2.5 };

test("the step comes from the exercise's equipment, like the server", () => {
  expect(incrementFor("Barbell", increments)).toBe("2.500");
  expect(incrementFor("e-z curl bar", increments)).toBe("2.500");
  expect(incrementFor("dumbbell", increments)).toBe("2.000");
  expect(incrementFor("kettlebells", increments)).toBe("4.000");
  expect(incrementFor("body only", increments)).toBe("2.500");
});

test("40% and 80% of 60 kg on a 2.5 kg step, halves rounding up", () => {
  const steps = [
    { percent: 40, reps: 10 },
    { percent: 80, reps: 6 },
  ];
  expect(warmupWeights(steps, "60.000", "2.500")).toEqual([
    { kg: "25.000", reps: 10 }, // 24 -> nearest 2.5 step, 25
    { kg: "47.500", reps: 6 }, // 48 -> 47.5
  ]);
  expect(warmupWeights([{ percent: 50, reps: 5 }], "25.000", "5.000")).toEqual([
    { kg: "15.000", reps: 5 }, // 12.5 is halfway: up to 15
  ]);
});

test("never as heavy as the first working set, and dropped when nothing is left", () => {
  expect(warmupWeights([{ percent: 95, reps: 3 }], "20.000", "5.000")).toEqual([
    { kg: "15.000", reps: 3 },
  ]);
  expect(warmupWeights([{ percent: 90, reps: 3 }], "5.000", "5.000")).toEqual([]);
  expect(warmupWeights([{ percent: 40, reps: 10 }], null, "2.500")).toEqual([]);
});
