import { describeChange } from "./sentences";
import { fromDisplay } from "./units";

test("more weight than last time names the amount in kg", () => {
  expect(describeChange({ kg: 57.5, reps: 9 }, { kg: 55, reps: 9 }, "kg")).toEqual({
    key: "change.more_kg",
    values: { amount: "2.5 kg" },
  });
});

test("less weight than last time", () => {
  expect(describeChange({ kg: 50, reps: 9 }, { kg: 55, reps: 9 }, "kg")).toEqual({
    key: "change.less_kg",
    values: { amount: "5 kg" },
  });
});

test("the same as last time", () => {
  expect(describeChange({ kg: 55, reps: 9 }, { kg: 55, reps: 9 }, "kg")).toEqual({
    key: "change.same",
    values: {},
  });
});

test("no last time means first time", () => {
  expect(describeChange({ kg: 40, reps: 10 }, undefined, "kg")).toEqual({
    key: "change.first_time",
    values: {},
  });
});

test("a lb user sees the difference in whole pounds, not converted kg", () => {
  const last = { kg: Number(fromDisplay(130, "lb")), reps: 8 };
  const today = { kg: Number(fromDisplay(135, "lb")), reps: 8 };
  expect(describeChange(today, last, "lb")).toEqual({
    key: "change.more_kg",
    values: { amount: "5 lb" },
  });
});

test("same weight with more or fewer reps counts the reps", () => {
  expect(describeChange({ kg: 55, reps: 10 }, { kg: 55, reps: 9 }, "kg")).toEqual({
    key: "change.more_reps",
    values: { n: "1" },
    count: 1,
  });
  expect(describeChange({ kg: 55, reps: 7 }, { kg: 55, reps: 9 }, "kg")).toEqual({
    key: "change.fewer_reps",
    values: { n: "2" },
    count: 2,
  });
});

test("bodyweight sets compare reps only", () => {
  expect(describeChange({ reps: 12 }, { reps: 10 }, "kg")).toEqual({
    key: "change.more_reps",
    values: { n: "2" },
    count: 2,
  });
});
