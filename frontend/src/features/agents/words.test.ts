/// <reference types="node" />
// What an agent did, in words: every tool the server has, done and failed.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ActivityLine } from "../../api/agents";
import i18n from "../../i18n";
import { changed, line, logged } from "../../test/agentsServer";
import type { ChangeLine } from "../plan/changeWords";
import { activityWords, byDay, dayHeading, lastUsed, mayDo, picturesOf, type Reader } from "./words";

const reader: Reader = { t: i18n.t, locale: "en", zone: "UTC", units: "kg" };
const title = (of: ActivityLine) => activityWords(of, reader).title;
const detail = (of: ActivityLine) => activityWords(of, reader).detail;

/** The tools as the server's own inventory test lists them, so a new one cannot be forgotten here. */
const inventory = readFileSync(
  join(import.meta.dirname, "../../../../backend/tests/mcp/test_inventory.py"),
  "utf8",
);
const tools = [...inventory.match(/^TOOLS = \{\n([\s\S]*?)^\}/m)![1]!.matchAll(/^ {4}"(\w+)":/gm)].map(
  (found) => found[1]!,
);

describe("every tool has words", () => {
  test("the server's list was read", () => expect(tools).toHaveLength(16));

  test.each(tools)("%s, done and failed", (tool) => {
    const done = title(line({ tools: [tool], made_something: true }));
    const failed = title(line({ tools: [tool], error_code: "not_found" }));
    expect(done).not.toBe("Used GymTracker");
    expect(failed).toMatch(/^Tried to /);
    expect(failed).not.toBe("Tried to use GymTracker");
    for (const said of [done, failed]) expect(said).not.toMatch(/agents\.|_|\{|undefined/);
  });

  test("one that this version does not know still says that the agent was here", () => {
    expect(title(line({ tools: ["from_the_future"] }))).toBe("Used GymTracker");
    expect(title(line({ tools: ["constructor"], error_code: "x" }))).toBe("Tried to use GymTracker");
  });
});

describe("reading", () => {
  test("names each thing once, the plan first", () => {
    const read = line({ tools: ["get_profile", "get_workout_history", "get_plan", "get_plan"], calls: 40 });
    expect(title(read)).toBe("Read your plan, workouts and About you answers");
    expect(detail(read)).toBe("10:08");
    expect(activityWords(read, reader, "Claude").title).toBe("Claude read your plan, workouts and About you answers");
  });

  test("only the library is not something of the person's", () => {
    expect(title(line({ tools: ["search_exercises", "get_exercise"] }))).toBe("Looked up exercises");
  });
});

describe("About you and the coach", () => {
  test("says that answers were sent for About you, never which, nor whether one was saved", () => {
    const update = line({ tools: ["update_about_you"] });
    expect(title(update)).toBe("Sent answers for About you");
    expect(detail(update)).toBe("10:08");
    expect(activityWords(update, reader, "Claude").title).toBe("Claude sent answers for About you");
    const tried = line({ tools: ["update_about_you"], error_code: "about_changed" });
    expect(title(tried)).toBe("Tried to send answers for About you");
  });

  test("names the guide on its own, and leaves it out beside what says more", () => {
    expect(title(line({ tools: ["get_coaching_guide"] }))).toBe("Read the coaching guide");
    expect(title(line({ tools: ["get_coaching_guide", "get_profile"] }))).toBe("Read your About you answers");
    expect(detail(line({ tools: ["get_coaching_guide"], error_code: "internal_error" }))).toBe(
      "It did not work. 10:08",
    );
  });
});

test("says that an agent set the plan you follow", () => {
  expect(title(line({ tools: ["follow_plan"] }))).toBe("Chose the plan you follow");
  const tried = line({ tools: ["follow_plan"], error_code: "other_plan_followed" });
  expect(title(tried)).toBe("Tried to choose the plan you follow");
  expect(detail(tried)).toBe("It did not work, and nothing changed. 10:08");
});

describe("a change", () => {
  test("is named by its day, with the first thing that changed and how many more", () => {
    expect(title(changed())).toBe("Changed Friday");
    expect(detail(changed())).toBe("Barbell squat instead of leg press, and 2 more. 10:10");
  });

  test.each([
    [[{ name: "B", weekday: 4 }, { name: "A", weekday: 0 }], false, "Changed Monday and Friday"],
    [[{ name: "A", weekday: 0 }, { name: "B", weekday: 2 }, { name: "C", weekday: 4 }], false, "Changed your plan"],
    [[{ name: "Day C", weekday: 4 }], true, "Changed your plan"],
    [[{ name: "Day C", weekday: null }], false, "Changed Day C"],
    [[], false, "Changed your plan"],
  ])("in %j (whole plan: %s): %s", (workouts, whole_plan, said) => {
    expect(title(changed({ workouts, whole_plan }))).toBe(said);
  });

  test("counts what the server left out", () => {
    const lines = [
      { key: "warmup_on" as const, workout: "Day C", exercises: ["Plank"], values: {} },
      { key: "more" as const, workout: null, exercises: [], values: { count: 7 } },
    ] as ChangeLine[];
    expect(detail(changed({ lines }))).toBe("Plank warm-up on, and 7 more. 10:10");
  });

  test("shows figures as the person reads them", () => {
    const only = (figures: object) => [
      { key: "weight" as const, workout: "Day C", exercises: ["Plank"], values: {}, ...figures },
    ];
    const weight = changed({ lines: only({ values: { from: "20", to: "22.5", sets: [1, 2] } }) });
    expect(detail(weight)).toBe("Plank weight 22.5 kg, was 20 (sets 1, 2). 10:10");
    expect(activityWords(weight, { ...reader, units: "lb" }).detail).toMatch(/^Plank weight 49(\.\d+)? lb, was 44(\.\d+)? \(/);
    const rest = changed({ lines: only({ key: "rest", values: { from: 120, to: 90 } }) });
    expect(detail(rest)).toBe("Plank rest 1:30, was 2:00. 10:10");
  });

  test("one from before changes were kept in words says when", () => {
    expect(detail(changed({ lines: [], workouts: [], whole_plan: true }))).toBe("10:10");
  });

  test("a new plan and an undone change", () => {
    expect(title(changed({ kind: "made", lines: [] }, { tools: ["create_plan"] }))).toBe("Made a new plan");
    expect(title(changed({ kind: "undone" }, { tools: ["undo_plan_change"] }))).toBe(
      "Undid a change to your plan",
    );
  });

  test("of a plan that is gone says so", () => {
    expect(detail(changed({ plan_id: null, lines: [] }))).toBe("The plan is no longer there. 10:10");
    expect(detail(line({ tools: ["change_plan"], made_something: true }))).toBe(
      "The plan is no longer there. 10:08",
    );
  });

  test("pictures what is in the plan now, not what a swap took out", () => {
    expect(picturesOf(changed()).map(({ slug }) => slug)).toEqual(["Barbell_Squat", "Plank"]);
  });
});

describe("a logged workout", () => {
  test("has its name and sets", () => {
    expect(title(logged())).toBe("Logged Day C");
    expect(detail(logged())).toBe("8 sets. 20:14");
  });

  test("of another day says which", () => {
    expect(detail(logged({ at: "2026-12-13T08:00:00Z" }))).toBe("8 sets on 11 December. 08:00");
  });

  test("deleted since, or there already", () => {
    expect(detail(logged({ workout: null }))).toBe("The workout was deleted since. 20:14");
    expect(title(line({ tools: ["log_workout"] }))).toBe("Sent a workout that was already logged");
  });
});

describe("what did not work says why", () => {
  test.each([
    ["change_plan", "missing_permission", "You didn't allow this. 10:08"],
    ["change_plan", "invalid_plan", "It did not work, and nothing changed. 10:08"],
    ["get_plan", "not_found", "It did not find what it asked for. 10:08"],
    ["get_plan", "internal_error", "It did not work. 10:08"],
  ])("%s: %s", (tool, error_code, said) => {
    expect(detail(line({ tools: [tool], error_code }))).toBe(said);
  });
});

describe("days and times", () => {
  test("are those of the person's time zone", () => {
    const late = line({ at: "2026-12-15T23:30:00Z" });
    const early = line({ at: "2026-12-15T22:30:00Z" });
    expect(byDay([late, early], "UTC").map(({ day }) => day)).toEqual(["2026-12-15"]);
    expect(byDay([late, early], "Europe/Berlin").map(({ day }) => day)).toEqual(["2026-12-16", "2026-12-15"]);
  });

  test("near days have names", () => {
    expect(dayHeading("2026-12-16", reader)).toBe("Today");
    expect(dayHeading("2026-12-15", reader)).toBe("Yesterday");
    expect(dayHeading("2026-12-13", reader)).toBe("Sunday, 13 December");
    const used = (at: string | null, signed_in = true) => lastUsed({ last_used_at: at, signed_in }, reader);
    expect(used("2026-12-16T10:10:00Z")).toBe("Last used today, 10:10");
    expect(used("2026-12-09T10:10:00Z")).toBe("Last used 9 December");
    expect(used(null)).toBe("Not used yet");
    expect(used("2026-12-09T10:10:00Z", false)).toBe("Signed out. Last used 9 December");
  });
});

test("what an agent may do, in one line", () => {
  expect(mayDo(i18n.t, ["history:read", "plans:write", "workouts:write"], "en")).toBe(
    "Read history, edit plans, log workouts",
  );
});
