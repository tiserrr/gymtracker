// The rules of Today without signal. The goal, the days of the plates and the milestones run the
// same cases as the server (`fixtures/today-cases.json`). Invented lifts, figures and ids.
import cases from "../../../../fixtures/today-cases.json";
import type { Marks } from "../../lib/bests";
import { weightGoal } from "../../lib/plates";
import type { Units } from "../../lib/units";
import {
  exerciseItem,
  exerciseSummary,
  prepared,
  preparedItem,
  repsSet,
  substitute,
} from "../../test/workoutFixtures";
import { foldOf, sessionReward, withFolds } from "../workout/rewards";
import {
  createWorkout,
  type LoggedSet,
  type PreparedWorkout,
  type WorkoutState,
} from "../workout/workoutMachine";
import {
  type Board,
  type BoardFold,
  type BoardView,
  chooseGoals,
  type FinishedToday,
  foldIntoBoard,
  type LiftGoal,
  offlineToday,
  type Today,
  withFinished,
} from "./offlineToday";

const HOUR = 3_600_000;
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);

// ---- The workouts

type WeekWorkout = Today["week"][number];

// Wednesday 16 December 2026: Day A on Monday, Day B on Wednesday, Day C on Friday.
const WEDNESDAY = "2026-12-16";
const day = (
  id: string,
  weekday: number | null,
  state: WeekWorkout["state"],
  done_on: string | null = null,
): WeekWorkout => ({
  workout_id: id,
  name: `Day ${id}`,
  weekday,
  predicted_s: 3600,
  state,
  done_on,
});
const offer = (id: string, reason: Today["workouts"][number]["reason"]) => ({
  workout_id: id,
  name: `Day ${id}`,
  predicted_s: 3600,
  reason,
});

function today(parts: Partial<Today> = {}): Today {
  return {
    plan_id: "plan-1",
    workouts: [offer("B", "weekday")],
    week: [day("A", 0, "done", "2026-12-14"), day("B", 2, "today"), day("C", 4, "upcoming")],
    next: { workout_id: "C", date: "2026-12-18" },
    done_this_week: 1,
    done_sessions: [],
    rotated_from: null,
    active_session_id: null,
    unseen_agent_changes: [],
    ...parts,
  };
}

const finished = (workoutId: string, startedAt: number, planId = "plan-1"): FinishedToday => ({
  sessionId: `s-${workoutId}-${startedAt}`,
  planId,
  workoutId,
  startedAt,
});

describe("the kept answer", () => {
  test("on its own day it is as it was", () => {
    expect(offlineToday({ date: WEDNESDAY, today: today() }, WEDNESDAY)).toEqual(today());
  });

  test("on the next day it offers nothing as today's and lists every workout", () => {
    expect(offlineToday({ date: WEDNESDAY, today: today() }, "2026-12-17")).toEqual({
      ...today(),
      workouts: [],
      week: [day("A", 0, "open"), day("B", 2, "open"), day("C", 4, "open")],
      next: null,
    });
  });

  test("the count of the week ends with its Sunday", () => {
    const count = (date: string) => offlineToday({ date: WEDNESDAY, today: today() }, date);
    expect(count("2026-12-20").done_this_week).toBe(1);
    expect(count("2026-12-21").done_this_week).toBe(0);
  });
});

describe("a workout finished on this phone since the answer", () => {
  const after = (kept: Today, done: FinishedToday[], date = WEDNESDAY, zone = "UTC") =>
    withFinished(kept, done, date, zone);

  test("nothing finished: as it was", () => {
    expect(after(today(), [])).toEqual(today());
  });

  test("today's is done, and what comes next is no longer offered as today's", () => {
    expect(after(today(), [finished("B", noon(WEDNESDAY))])).toEqual({
      ...today(),
      workouts: [],
      week: [day("A", 0, "done", "2026-12-14"), day("B", 2, "done", WEDNESDAY), day("C", 4, "upcoming")],
      done_this_week: 2,
    });
  });

  test("after today's, the oldest waiting one is offered", () => {
    // In plan order Tuesday's comes before Monday's: the weekday decides, not the order.
    const week = [day("C", 1, "waiting"), day("A", 0, "waiting"), day("B", 2, "today")];
    const kept = today({ week, next: { workout_id: "A", date: "2026-12-21" } });
    expect(after(kept, [finished("B", noon(WEDNESDAY))]).workouts).toEqual([offer("A", "waiting")]);
  });

  test("Friday's done ahead: today's stays, and next is Monday of next week", () => {
    const done = after(today(), [finished("C", noon(WEDNESDAY))]);
    expect(done.workouts).toEqual([offer("B", "weekday")]);
    expect(done.next).toEqual({ workout_id: "A", date: "2026-12-21" });
  });

  test("a workout without a weekday can be done too, and is never next", () => {
    const kept = today({ week: [day("X", null, "open"), ...today().week] });
    const done = after(kept, [finished("X", noon(WEDNESDAY))]);
    expect(done.week[0]).toEqual(day("X", null, "done", WEDNESDAY));
    expect(done.next).toEqual({ workout_id: "C", date: "2026-12-18" });
  });

  test("done twice: the later day, in the order done", () => {
    const done = after(today(), [
      finished("C", noon(WEDNESDAY)),
      finished("C", noon("2026-12-15")),
    ]);
    expect(done.week[2]!.done_on).toBe(WEDNESDAY);
    expect(done.done_this_week).toBe(3);
  });

  test("the day is the user's: late on Sunday in New York is last week", () => {
    const sundayEvening = Date.parse("2026-12-14T03:00:00Z"); // 22:00 on the 13th there
    const kept = today({ week: [day("A", 0, "waiting")], done_this_week: 0 });
    expect(after(kept, [finished("A", sundayEvening)], WEDNESDAY, "America/New_York")).toEqual(kept);
    expect(after(kept, [finished("A", sundayEvening)]).week[0]!.done_on).toBe("2026-12-14");
  });

  test("another plan's workout counts for the week only", () => {
    const done = after(today(), [finished("B", noon(WEDNESDAY), "plan-2")]);
    expect(done).toEqual({ ...today(), done_this_week: 2 });
  });

  test("it is no longer offered to resume; another one is", () => {
    const b = finished("B", noon(WEDNESDAY));
    expect(after(today({ active_session_id: b.sessionId }), [b]).active_session_id).toBeNull();
    expect(after(today({ active_session_id: "s-9" }), [b]).active_session_id).toBe("s-9");
  });

  test("a rotation goes on to the workout after it, and round again", () => {
    const week = ["A", "B", "C"].map((id) => day(id, null, "open"));
    const kept = today({ workouts: [offer("B", "next_in_rotation")], week, next: null });
    const next = (...done: FinishedToday[]) => after(kept, done).workouts;
    expect(next(finished("B", noon(WEDNESDAY)))).toEqual([offer("C", "next_in_rotation")]);
    // The last one done decides, whatever order they are kept in.
    expect(next(finished("C", noon(WEDNESDAY)), finished("B", noon("2026-12-15")))).toEqual([
      offer("A", "next_in_rotation"),
    ]);
    // It has left the plan: the server starts again from the first.
    expect(next(finished("gone", noon(WEDNESDAY)))).toEqual([offer("A", "next_in_rotation")]);
  });

  describe("a rotation goes on from the latest by start, as the server orders them", () => {
    const week = ["A", "B", "C"].map((id) => day(id, null, "open"));
    // The server counts B, done on another phone at noon on Tuesday, and offers C.
    const r = { session_id: "0000-r", started_at: "2026-12-15T12:00:00Z" };
    const kept = today({
      workouts: [offer("C", "next_in_rotation")],
      week,
      next: null,
      rotated_from: r,
    });
    const next = (f: FinishedToday, date = WEDNESDAY) => after(kept, [f], date).workouts[0]!.name;

    test("one started before it changes nothing offered; one after it does", () => {
      expect(next(finished("A", noon("2026-12-14")))).toBe("Day C");
      expect(next(finished("A", noon(WEDNESDAY)))).toBe("Day B");
    });

    test("one of last week counts for the order too, not for this week", () => {
      const monday = "2026-12-21";
      const sunday = finished("A", noon("2026-12-20"));
      expect(next(sunday, monday)).toBe("Day B");
      expect(after(kept, [sunday], monday).done_this_week).toBe(kept.done_this_week);
    });

    test("started at the same moment: the higher id is the later one", () => {
      const same = finished("A", noon("2026-12-15"));
      expect(next({ ...same, sessionId: "0000-a" })).toBe("Day C");
      expect(next({ ...same, sessionId: "0000-z" })).toBe("Day B");
      const two = [
        { ...finished("A", noon(WEDNESDAY)), sessionId: "0000-z" },
        { ...finished("B", noon(WEDNESDAY)), sessionId: "0000-y" },
      ];
      expect(after(kept, two).workouts[0]!.name).toBe("Day B");
    });
  });

  test("a weekday done again earlier keeps the later day the server gave", () => {
    const kept = today({ week: [day("A", 0, "done", WEDNESDAY), day("B", 2, "today")] });
    const done = after(kept, [finished("A", noon("2026-12-14"))]);
    expect(done.week[0]!.done_on).toBe(WEDNESDAY);
  });

  test("on a later day it is marked in the list, and still nothing is offered", () => {
    const kept = offlineToday({ date: WEDNESDAY, today: today() }, "2026-12-17");
    const done = after(kept, [finished("B", noon("2026-12-17"))], "2026-12-17");
    expect(done.week[1]).toEqual(day("B", 2, "done", "2026-12-17"));
    expect(done).toMatchObject({ workouts: [], next: null });
  });
});

// ---- The goals, the shared cases

const liftGoal = (slug: string, fraction: number): LiftGoal => ({
  slug,
  name: slug,
  family: "weight",
  next: "100",
  now: "90",
  to_go: "10",
  fraction,
});

test.each(cases.choose_goals)("goals: $name", (c) => {
  const lifts = c.lifts.map((lift) => liftGoal(lift.slug, lift.fraction));
  const { goal, nearly } = chooseGoals(lifts, c.today, new Set(c.held), c.workouts);
  expect(goal.slug).toBe(c.goal);
  expect(nearly.map((lift) => lift.slug)).toEqual(c.nearly);
  if (c.workouts_goal) expect(goal).toMatchObject({ family: "workouts", ...c.workouts_goal });
  else expect(goal.family).toBe("weight");
});

// ---- The plates and their days, the shared cases, through the same steps as on the phone:
// each session is a finished workout, started from the marks the ones before it left.

const LIFT = "invented_lift";
const EMPTY: Board = {
  goal: { ...liftGoal("", 0), slug: null, name: null, family: "workouts" },
  nearly: [],
  stacks: [],
  plates: [],
  plates_total: 0,
};

const NEVER: Marks = {
  start_kg: null,
  left_kg: null,
  right_kg: null,
  reps: null,
  seconds: null,
  meters: null,
  sessions: 0,
};
const marks = (start: string, best: string): Marks => ({
  ...NEVER,
  start_kg: start,
  left_kg: best,
  right_kg: best,
  sessions: 3,
});

type LiftSet = { kg: string | null; reps: number; side: string | null };

function session(
  workout: PreparedWorkout,
  sessionId: string,
  startedAt: number,
  sets: LiftSet[],
  slug = LIFT,
): WorkoutState {
  const state = createWorkout({ sessionId, planId: "plan-1", prepared: workout });
  const logged = sets.map((set, i): LoggedSet => ({
    id: `${sessionId}-${i}`,
    stepKey: null,
    itemId: "i-1",
    sectionId: "s-main",
    slug,
    setIndex: i,
    kind: "working",
    side: set.side as LoggedSet["side"],
    kg: set.kg,
    reps: set.reps,
    duration_s: null,
    distance_m: null,
    pain: null,
    note: null,
    restTakenS: null,
    startedAt: startedAt + i,
    completedAt: startedAt + i + 1,
    updatedAt: startedAt + i + 1,
    removed: false,
  }));
  return {
    ...state,
    status: "finished",
    startedAt,
    endedAt: startedAt + HOUR,
    sets: Object.fromEntries(logged.map((set) => [set.id, set])),
  };
}

function oneLift(equipment: string, liftMarks: Marks | null = null): PreparedWorkout {
  const exercise = { ...exerciseSummary(LIFT, "Invented lift"), equipment };
  return prepared(
    [exerciseItem("i-1", LIFT, [repsSet("p1", 90)])],
    [preparedItem("i-1", LIFT, "Invented lift", { exercise, marks: liftMarks })],
  );
}

const foldOfState = (state: WorkoutState, units: Units): BoardFold => ({
  fold: foldOf(state),
  plates: sessionReward(state, units).plates,
});

/** The board after these sessions, all of them finished without signal. */
function boardAfter(equipment: string, units: Units, sessions: { day: string; sets: LiftSet[] }[]) {
  const start = oneLift(equipment);
  let now = start;
  const folds: BoardFold[] = [];
  for (const [i, { day: on, sets }] of sessions.entries()) {
    folds.push(foldOfState(session(now, `s-${i}`, noon(on), sets), units));
    now = withFolds(start, folds.map((f) => f.fold));
  }
  return foldIntoBoard(EMPTY, folds, [now], { units, timeZone: "UTC", workoutId: "w-a" });
}

/** The plates of a family, lowest first, as the cases list them. */
const wonOf = (board: Board, family: string) =>
  board.plates
    .filter((plate) => plate.family === family)
    .map((plate) => [plate.value, plate.won_on])
    .sort((a, b) => Number(a[0]) - Number(b[0]));

test.each(cases.won_days)("days of the plates: $name", (c) => {
  expect(wonOf(boardAfter(c.equipment, c.units as Units, c.sessions), "weight")).toEqual(c.won);
});

test.each(cases.milestone_days)("days of the milestones: $name", (c) => {
  const sessions = c.sessions.map(({ day: on, kg }) => ({
    day: on,
    sets: [{ kg: kg === "0" ? null : kg, reps: 1, side: null }],
  }));
  // Body only: no weight plates beside the milestones.
  expect(wonOf(boardAfter("body only", c.units as Units, sessions), c.family)).toEqual(c.won);
});

// ---- The board

const RDL = "romanian_deadlift";
const NAMES: Record<string, string> = { [RDL]: "Romanian deadlift" };
const VIEW: BoardView = { units: "kg", timeZone: "UTC", workoutId: "w-a" };
const set = (kg: string): LiftSet => ({ kg, reps: 6, side: null });

/** A workout with these lifts (barbell), each [slug, start, best] or with item answers. */
function workoutOf(
  id: string,
  lifts: [string, string, string, Parameters<typeof preparedItem>[3]?][],
): PreparedWorkout {
  const made = prepared(
    lifts.map(([slug], i) => exerciseItem(`i-${i + 1}`, slug, [repsSet("p1", 90)])),
    lifts.map(([slug, start, best, item], i) =>
      preparedItem(`i-${i + 1}`, slug, NAMES[slug] ?? slug, { marks: marks(start, best), ...item }),
    ),
    { totals: { workouts: 40, sets: 700, volume_kg: "5000.000" } },
  );
  made.session_template.workout.id = id;
  return made;
}

const serverLift = (slug: string, next: number, now: number, fraction: number): LiftGoal => ({
  ...liftGoal(slug, fraction),
  next: String(next),
  now: String(now),
  to_go: String(next - now),
});

const board = (parts: Partial<Board> = {}): Board => ({
  ...EMPTY,
  goal: serverLift(RDL, 80, 75, 0.5),
  ...parts,
});

describe("folding into the board", () => {
  const before = workoutOf("w-a", [[RDL, "62.500", "75.000"]]);
  const done = (kg: string, id = "s-1", at = noon(WEDNESDAY)) =>
    foldOfState(session(before, id, at, [set(kg)], RDL), "kg");
  const with80 = withFolds(before, [done("80.000").fold]);

  test("the 80 won: the 90 is next, by the function Lift uses, with the plate and the stack", () => {
    const folded = foldIntoBoard(board({ plates_total: 7 }), [done("80.000")], [with80], VIEW);
    const lift = weightGoal(with80.items[0]!.marks!, "barbell", "kg")!;
    expect(folded.goal).toMatchObject({ slug: RDL, next: "90", to_go: String(lift.toGo) });
    expect(folded.plates).toEqual([
      { family: "weight", value: "80", slug: RDL, name: NAMES[RDL], won_on: WEDNESDAY },
    ]);
    expect(folded.plates_total).toBe(8);
    expect(folded.stacks.map((s) => s.session_id)).toEqual(["s-1"]);
  });

  test("a plate the board or an earlier workout has is not added again", () => {
    const had = {
      family: "weight" as const,
      value: "80.000",
      slug: RDL,
      name: "Romanian deadlift",
      won_on: "2026-12-09",
    };
    const once = foldIntoBoard(
      board({ plates: [had], plates_total: 1 }),
      [done("80.000", "s-2"), done("80.000", "s-1", noon("2026-12-15"))],
      [with80],
      VIEW,
    );
    expect(once.plates).toEqual([had]);
    expect(once.plates_total).toBe(1);
    const two = [done("80.000", "s-2"), done("80.000", "s-1", noon("2026-12-15"))];
    expect(foldIntoBoard(board(), two, [with80], VIEW).plates.map((p) => p.won_on)).toEqual([
      "2026-12-15",
    ]);
  });

  test("plates of one day: weights, the heaviest first, then workouts, then lifted", () => {
    const close = { ...before, totals: { workouts: 49, sets: 700, volume_kg: "9999.000" } };
    const fold = foldOfState(session(close, "s-1", noon(WEDNESDAY), [set("90.000")], RDL), "kg");
    const older = {
      family: "weight" as const,
      value: "200",
      slug: "leg_press",
      name: "Leg press",
      won_on: "2026-12-09",
    };
    const all = foldIntoBoard(board({ plates: [older] }), [fold], [with80], VIEW).plates;
    expect(all.map((p) => [p.family, p.value])).toEqual([
      ["weight", "90"],
      ["weight", "80"],
      ["workouts", "50"],
      ["lifted", "10"],
      ["weight", "200"],
    ]);
  });

  test("at most 24 plates, all of them counted", () => {
    const plates = Array.from({ length: 24 }, (_, i) => ({
      family: "weight" as const,
      value: String(10 * (i + 1)),
      slug: "leg_press",
      name: "Leg press",
      won_on: "2026-12-01",
    }));
    const full = board({ plates, plates_total: 30 });
    const folded = foldIntoBoard(full, [done("80.000")], [with80], VIEW);
    expect(folded.plates).toHaveLength(24);
    expect(folded.plates[0]!.value).toBe("80");
    expect(folded.plates_total).toBe(31);
  });

  test("the last six stacks by day, dated in the user's zone, and none for only warm-ups", () => {
    const stacks = [9, 10, 11, 12, 13, 14].map((d) => ({
      session_id: `old-${d}`,
      date: `2026-12-${String(d).padStart(2, "0")}`,
      workout_name: "Day B",
      blocks: [false],
    }));
    const late = done("75.000", "s-late", Date.parse("2026-12-17T03:00:00Z"));
    const old = done("75.000", "s-old", noon("2026-12-12"));
    const empty = foldOfState(session(before, "s-none", noon(WEDNESDAY), []), "kg");
    const folded = foldIntoBoard(board({ stacks }), [late, old, empty], [with80], {
      ...VIEW,
      timeZone: "America/New_York",
    });
    expect(folded.stacks.map((s) => [s.session_id, s.date])).toEqual([
      ["old-11", "2026-12-11"],
      ["old-12", "2026-12-12"],
      ["s-old", "2026-12-12"],
      ["old-13", "2026-12-13"],
      ["old-14", "2026-12-14"],
      ["s-late", "2026-12-16"],
    ]);
  });

  test("goals: the shown workout's lifts, nearly the others; one in no kept workout stays", () => {
    const other = workoutOf("w-b", [["bench", "60.000", "66.000"], ["row", "60.000", "61.000"]]);
    const elsewhere = serverLift("curl", 30, 29, 0.8);
    const folded = foldIntoBoard(
      board({ nearly: [elsewhere, serverLift("bench", 70, 69, 0.9)] }),
      [done("80.000")],
      [other, with80],
      VIEW,
    );
    expect(folded.goal.slug).toBe(RDL);
    expect(folded.nearly).toEqual([
      elsewhere,
      expect.objectContaining({ slug: "bench", now: "66", to_go: "4" }),
    ]);
  });

  test("a lift in two workouts takes the shown one's marks, else the newest answer's", () => {
    const stale = workoutOf("w-b", [[RDL, "62.500", "75.000"]]);
    expect(foldIntoBoard(board(), [], [with80, stale], VIEW).goal.now).toBe("80");
    const none = { ...VIEW, workoutId: null };
    const ninety = workoutOf("w-b", [[RDL, "62.500", "96.000"]]);
    expect(foldIntoBoard(board(), [], [with80, ninety], none).nearly[0]!.now).toBe("96");
  });

  test("a substitute with marks can be nearly yours; it is never today's goal", () => {
    const subs = {
      substitutes: [substitute("good_morning", "Good morning"), substitute("squat", "Squat")],
      substitute_marks: { good_morning: marks("40.000", "49.000") },
    };
    const folded = foldIntoBoard(
      board(),
      [],
      [workoutOf("w-a", [[RDL, "62.500", "75.000", subs]])],
      VIEW,
    );
    expect(folded.goal.slug).toBe(RDL);
    expect(folded.nearly.map((lift) => [lift.slug, lift.name])).toEqual([
      ["good_morning", "Good morning"],
    ]);
  });

  test("a held lift is neither, and in a lighter week none is", () => {
    const held = { suggestion: { reason: "hold_pain" as const, sets: [] } };
    const holding = workoutOf("w-a", [
      [RDL, "62.500", "79.000", held],
      ["row", "60.000", "61.000"],
      ["bench", "60.000", "66.000"],
    ]);
    const folded = foldIntoBoard(board(), [], [holding], VIEW);
    expect([folded.goal.slug, folded.nearly]).toEqual(["bench", []]);

    const quiet = { goal: { family: "workouts", next: "50" }, nearly: [] };
    const light = { ...holding, deload_week: true };
    const server = board({ nearly: [serverLift("curl", 30, 29, 0.8)] });
    expect(foldIntoBoard(server, [], [light], VIEW)).toMatchObject(quiet);
    expect(foldIntoBoard(server, [], [light], { ...VIEW, workoutId: null })).toMatchObject(quiet);
  });

  test("no workout shown: the next workouts plate, and no held lift is nearly", () => {
    const held = { suggestion: { reason: "hold_pain" as const, sets: [] } };
    const a = workoutOf("w-a", [[RDL, "62.500", "79.000", held]]);
    const b = workoutOf("w-b", [["bench", "60.000", "66.000"]]);
    const folded = foldIntoBoard(board(), [], [a, b], { ...VIEW, workoutId: null });
    expect(folded.goal).toMatchObject({ slug: null, family: "workouts", next: "50", now: "40" });
    expect(folded.nearly.map((lift) => lift.slug)).toEqual(["bench"]);
  });

  test("a lift held in another kept workout is neither, also with one shown", () => {
    const held = { suggestion: { reason: "hold_pain" as const, sets: [] } };
    const a = workoutOf("w-a", [[RDL, "62.500", "75.000"]]);
    const b = workoutOf("w-b", [["bench", "60.000", "66.000", held]]);
    // The server says nothing is nearly; the board must not bring the held lift back.
    expect(foldIntoBoard(board(), [], [b, a], VIEW).nearly).toEqual([]);
  });

  test("a lighter week of another kept workout does not silence this one", () => {
    // As the server sends it: every lift with history has the lighter week as its reason.
    const lighter = { suggestion: { reason: "deload" as const, sets: [] } };
    const over = {
      ...workoutOf("w-b", [
        ["bench", "60.000", "66.000", lighter],
        [RDL, "62.500", "75.000", lighter],
      ]),
      deload_week: true,
    };
    const now = workoutOf("w-a", [[RDL, "62.500", "75.000"]]);
    const folded = foldIntoBoard(board(), [], [over, now], VIEW);
    expect([folded.goal.slug, folded.nearly.map((lift) => lift.slug)]).toEqual([RDL, ["bench"]]);
  });

  test("with no workout shown, the newest answer says whether the week is lighter", () => {
    const older = { ...workoutOf("w-a", [["bench", "60.000", "66.000"]]), deload_week: true };
    const newer = workoutOf("w-b", [["row", "60.000", "66.000"]]);
    const none = { ...VIEW, workoutId: null };
    const slugs = (kept: PreparedWorkout[]) =>
      foldIntoBoard(board(), [], kept, none).nearly.map((lift) => lift.slug);
    expect(slugs([older, newer])).toEqual(["bench", "row", RDL]);
    expect(slugs([newer, older])).toEqual([]);
  });

  test("a lift gone from the library has no name; an item gone from the workout is left out", () => {
    const missing = workoutOf("w-a", [[RDL, "62.500", "75.000", { exercise: null }]]);
    const held = { reason: "hold_pain" as const, sets: [] };
    const gone = preparedItem("i-gone", "bench", "Bench", {
      marks: marks("60.000", "69.000"),
      suggestion: held,
    });
    const folded = foldIntoBoard(
      board(),
      [],
      [{ ...missing, items: [...missing.items, gone] }],
      VIEW,
    );
    expect(folded.goal).toMatchObject({ slug: RDL, name: null, next: "80" });
    expect(folded.nearly).toEqual([]);
  });

  test("totals not known, or no copy of the shown workout: the board stays as it was", () => {
    const folds = [done("80.000")];
    const same = board();
    expect(foldIntoBoard(same, folds, [{ ...with80, totals: null }], VIEW)).toBe(same);
    expect(foldIntoBoard(same, folds, [workoutOf("w-b", [])], VIEW)).toBe(same);
    expect(foldIntoBoard(same, folds, [], { ...VIEW, workoutId: null })).toBe(same);
  });
});
