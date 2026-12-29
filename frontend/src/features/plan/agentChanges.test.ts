import i18n from "../../i18n";
import { agentChange, olderChange } from "../../test/agentChanges";
import { changesSentence, groupsOf, marksOf, undoneSentence } from "./agentChanges";
import type { ChangeLine } from "./changeWords";

const say = (...changes: Parameters<typeof changesSentence>[1]) => changesSentence(i18n.t, changes, "en");

test("one line says who changed what, however much it was", () => {
  const day = (name: string, weekday: number | null) => ({ name, weekday });
  expect(say(agentChange())).toBe("Claude changed Monday");
  expect(say(agentChange({ workouts: [day("C", 4), day("A", 0)] }))).toBe("Claude changed Monday and Friday");
  expect(say(agentChange({ workouts: [day("A", 0), day("B", 2), day("C", 4)] }))).toBe("Claude changed your plan");
  expect(say(agentChange({ workouts: [], whole_plan: true }))).toBe("Claude changed your plan");
  expect(say(agentChange({ workouts: [day("Day C", null)] }))).toBe("Claude changed Day C");
  expect(say(agentChange(), olderChange())).toBe("Claude made 2 changes");
  expect(say(agentChange(), olderChange({ agent: "Helper" }))).toBe("Your agents made 2 changes");
  expect(say(agentChange(), agentChange({ kind: "made", agent: "Helper" }))).toBe("Helper made a new plan");
  expect(say(...Array.from({ length: 50 }, () => agentChange()))).toBe("Claude made at least 50 changes");
});

test("after an undo only what is true is said", () => {
  const undone = (now: "plan" | "workouts" | null, change = agentChange()) =>
    undoneSentence(i18n.t, change, now, "en");
  expect(undone("workouts")).toBe("Undone. Monday is as it was.");
  expect(undone("plan")).toBe("Undone. Monday is as it was.");
  expect(undone(null)).toBe("Undone. Later changes are still in place.");
  const two = agentChange({ workouts: [{ name: "A", weekday: 0 }, { name: "C", weekday: 4 }] });
  expect(undone("workouts", two)).toBe("Undone. Monday and Friday are as they were.");
  const whole = agentChange({ workouts: [], whole_plan: true });
  expect(undone("plan", whole)).toBe("Undone. Your plan is as it was.");
  expect(undone("workouts", whole)).toBe("Undone. Everything it changed is as it was.");
  const added = agentChange({ lines: [{ key: "workout_added", workout: "Day A", exercises: [], values: {} }] });
  expect(undone("plan", added)).toBe("Undone. Your plan is as it was.");
});

test("the rows: one for each exercise of a workout, and what is not listed stands apart", () => {
  const line = (key: ChangeLine["key"], workout: string | null, exercises: string[] = []): ChangeLine => ({
    key,
    workout,
    exercises,
    values: {},
  });
  const groups = groupsOf([
    line("plan_notes", null),
    line("rest", "A", ["squat"]),
    line("sets", "A", ["squat"]),
    line("rest", "B", ["squat"]),
    line("group_made", "B", ["push", "row"]),
    line("more", null),
  ]);
  expect(groups.map((g) => [g.workout, g.more, g.rows.map((r) => [r.slugs.join("+"), r.lines.length])])).toEqual([
    [null, false, [["", 1]]],
    ["A", false, [["squat", 2]]],
    ["B", false, [["squat", 1], ["push", 1]]],
    [null, true, [["", 1]]],
  ]);
});

test("marked in the week is what is there now, in its own workout", () => {
  const marked = marksOf([agentChange()]);
  expect(marked("Day A", "barbell_squat")).toBe(true);
  expect(marked("Day A", "leg_press")).toBe(false);
  expect(marked("Day B", "barbell_squat")).toBe(false);
});
