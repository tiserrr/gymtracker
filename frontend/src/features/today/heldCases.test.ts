// Held lifts on the phone (spec redesign §5.3): Today and Lift give the server's answer in every
// case of `fixtures/held-cases.json`, which `backend/tests/progress/test_held_everywhere.py`
// requires of every route. `prepared` in a case is what the server sends; `held` is what the phone
// must say. Invented figures and ids.
import cases from "../../../../fixtures/held-cases.json";
import type { Marks } from "../../lib/bests";
import { exerciseItem, prepared, preparedItem, repsSet, substitute } from "../../test/workoutFixtures";
import { liftPlate, sinceLastRest } from "../workout/rewards";
import {
  createWorkout,
  currentStep,
  type PreparedWorkout,
  reduce,
  type StepView,
  type SuggestionReason,
  type WorkoutState,
} from "../workout/workoutMachine";
import { type Board, foldIntoBoard } from "./offlineToday";

// Half way and more to the next plate, so that a lift that is not held is "nearly yours".
const MARKS: Marks = {
  start_kg: "70.000",
  left_kg: "76.000",
  right_kg: "76.000",
  reps: null,
  seconds: null,
  meters: null,
  sessions: 4,
};

const BOARD: Board = {
  goal: {
    slug: null,
    name: null,
    family: "workouts",
    next: "10",
    now: "8",
    to_go: "2",
    fraction: 0.8,
  },
  nearly: [],
  stacks: [],
  plates: [],
  plates_total: 0,
};

type Case = (typeof cases.cases)[number];
interface Sent {
  deload_week: boolean;
  reasons: Record<string, string>;
  /** By planned lift: its substitutes, and why each is held. */
  substitutes: Record<string, Record<string, "pain" | "deload" | null>>;
}

const swapsOf = (sent: Sent, slug: string) => Object.entries(sent.substitutes[slug] ?? {});

/** The prepared workout as the server sends it in this case. */
function kept(id: string, sent: Sent): PreparedWorkout {
  const lifts = Object.entries(sent.reasons);
  const made = prepared(
    lifts.map(([slug]) => exerciseItem(`i-${slug}`, slug, [repsSet("p1", 90), repsSet("p2", 90)])),
    lifts.map(([slug, reason]) =>
      preparedItem(`i-${slug}`, slug, slug, {
        marks: MARKS,
        suggestion: { reason: reason as SuggestionReason, sets: [] },
        substitutes: swapsOf(sent, slug).map(([to, held]) => ({ ...substitute(to, to), held })),
        substitute_marks: Object.fromEntries(swapsOf(sent, slug).map(([to]) => [to, MARKS])),
      }),
    ),
    { totals: { workouts: 8, sets: 8, volume_kg: "5000.000" } },
  );
  made.session_template.workout.id = id;
  return { ...made, deload_week: sent.deload_week };
}

const preparedOf = (c: Case) =>
  Object.entries(c.prepared as Record<string, Sent>).map(([id, sent]) => kept(id, sent));

const openLifts = (c: Case) =>
  Object.entries(c.held)
    .filter(([, why]) => why === null)
    .map(([slug]) => slug)
    .sort();

test.each(cases.cases)("Today: $name", (c) => {
  const view = { units: "kg" as const, timeZone: "UTC", workoutId: c.today };
  const folded = foldIntoBoard(BOARD, [], preparedOf(c), view);
  const shown = [folded.goal, ...folded.nearly].flatMap((lift) => lift.slug ?? []);
  expect(shown.sort()).toEqual(openLifts(c));
});

/** The workout started with this one exercise: the plate on Lift is that of the set on screen. */
function startedWith(workout: PreparedWorkout, at: number): WorkoutState {
  const section = workout.session_template.workout.sections![0]!;
  const created = createWorkout({
    owner: "u-1",
    sessionId: "s-1",
    planId: "plan-1",
    prepared: {
      ...workout,
      session_template: {
        ...workout.session_template,
        workout: {
          ...workout.session_template.workout,
          sections: [{ ...section, items: [section.items![at]!] }],
        },
      },
    },
  });
  return reduce(created, { type: "START" }, 0);
}

/** The lift on screen, its plate on Lift, and whether Rest has a goal after a set of it. */
function shown(state: WorkoutState): [string, string, boolean] {
  const step: StepView = currentStep(state)!;
  const plate = liftPlate(state, step, "kg").kind;
  const heavier = { type: "ADJUST", field: "kg", value: "77.000" } as const;
  const rest = reduce(reduce(state, heavier, 1), { type: "SET_DONE", setId: "a" }, 2);
  expect(rest.phase).toBe("rest");
  return [step.slug, plate, sinceLastRest(rest, "kg").goal !== null];
}

const wanted = (slug: string, why: string | null) => [slug, why ? "plain" : "next", why === null];

test.each(cases.cases)("Lift and Rest: $name", (c) => {
  const held = c.held as Record<string, string | null>;
  for (const workout of preparedOf(c)) {
    workout.items.forEach((item, at) => {
      const slug = item.exercise!.slug;
      expect(shown(startedWith(workout, at))).toEqual(wanted(slug, held[slug]!));
    });
  }
});

test.each(cases.cases)("Lift and Rest after a swap: $name", (c) => {
  const held = c.held as Record<string, string | null>;
  let swaps = 0;
  for (const workout of preparedOf(c)) {
    workout.items.forEach((item, at) => {
      for (const { slug } of item.substitutes) {
        const swap = { type: "SWAP", itemId: item.item_id, slug } as const;
        const swapped = reduce(startedWith(workout, at), swap, 0);
        expect(shown(swapped)).toEqual(wanted(slug, held[slug]!));
        swaps++;
      }
    });
  }
  expect(swaps).toBe(2);
});
