// A past workout opened from Progress (spec §4.6): what its sheet shows, and changing its sets.
//
// It is in one of two places. If it is still on this phone (not all sent yet, say), that copy is
// the truth, and it is changed as on the workout screen: the reducer, then `saveChange`. If not, it
// is the server's, with the sets fixed here that are not sent yet over it, and a fix is stored and
// sent as that one set (`saveAlone`). Which of the two it is can change while the sheet is open,
// so it is looked at again for each change, and once more in the transaction that writes.
import { queryOptions } from "@tanstack/react-query";

import { api, getQueryClient, ME_KEY } from "../../api/client";
import { PROGRESS_KEY, unlessMissing } from "../../api/progress";
import type { components } from "../../api/schema";
import { ClearedMeanwhile } from "../../offline/clearings";
import { currentSessionId, hasUnsynced, inTurn, saveAlone, setsAlone } from "../../offline/queue";
import { isUnsaved } from "../../offline/unsaved";
import { type Amount, amountOf } from "../workout/rewards";
import {
  finishTimeS,
  type LastSet,
  liveSets,
  type LoggedSet,
  MAX_WORKOUT_S,
  reduce,
  sameSet,
  type SetValues,
  type WorkoutEvent,
  type WorkoutState,
} from "../workout/workoutMachine";
import {
  fetchSession,
  mergePending,
  newest,
  onPhone,
  saveChange,
  signedIn,
} from "../workout/workoutStore";

type ExerciseSummary = components["schemas"]["ExerciseSummary"];
type SessionSummary = components["schemas"]["SessionSummary"];

/** A workout, and whose it was when its sheet read it: a change is refused for anyone else. */
export interface PastWorkoutId {
  id: string;
  owner: string | undefined;
}

// ---- Changing a set

let last: Promise<unknown> = Promise.resolve();

/** One change after another: each starts from the workout as the one before it left it. */
function change(
  workout: PastWorkoutId,
  set: LoggedSet,
  edit: Partial<LoggedSet>,
  event: (setId: string) => WorkoutEvent,
): Promise<LoggedSet> {
  const run = last.then(() => changeNow(workout, set, edit, event));
  last = run.catch(() => undefined);
  return run;
}

async function changeNow(...[workout, set, edit, event]: Parameters<typeof change>) {
  for (;;) {
    const state = await onPhone(workout.id);
    if (state) {
      const setId = await currentSessionId(set.id); // it may have a new id since (`renameSet`)
      const after = reduce(state, event(setId), Date.now());
      if (after !== state) await saveChange(state, after);
      return after.sets[setId] ?? set;
    }
    const stored = await inTurn(() => saveAlone(workout, set, edit)).catch((error: unknown) => {
      // This phone is not theirs any more: ask who is signed in, so that the screen changes.
      if (error instanceof ClearedMeanwhile) {
        void getQueryClient().invalidateQueries({ queryKey: ME_KEY }, { cancelRefetch: false });
      }
      throw error;
    });
    // Null: the workout came onto this phone just now, so it is changed there.
    if (stored) {
      noteOnScreen(workout.id, stored);
      return stored;
    }
  }
}

/** Change a set's figures. Stored on this phone when this resolves; the caller then syncs. */
export const editPastSet = (workout: PastWorkoutId, set: LoggedSet, values: Partial<SetValues>) =>
  change(workout, set, values, (setId) => ({ type: "SET_EDIT", setId, values }));

/** Take a set out. Undo needs the set this returns: its stamp is newer than the one shown. */
export const removePastSet = (workout: PastWorkoutId, set: LoggedSet) =>
  change(workout, set, { removed: true }, (setId) => ({ type: "SET_REMOVE", setId }));

export const restorePastSet = (workout: PastWorkoutId, set: LoggedSet) =>
  change(workout, set, { removed: false }, (setId) => ({ type: "SET_RESTORE", setId }));

// ---- What the sheet shows

/** What this phone has of it: the workout itself, or the sets that wait without it. */
async function readHere(id: string) {
  const state = await onPhone(id);
  if (state) return { state, waiting: [], unsent: isUnsaved(id) || (await hasUnsynced(id)) };
  const waiting = await setsAlone(id);
  return { state, waiting, unsent: waiting.length > 0 };
}

/** The server's copy, with what waited here when it came: once that is sent, this still has it. */
async function readServer(id: string) {
  const owner = await signedIn();
  const [detail, summary] = await Promise.all([
    fetchSession(id),
    api<SessionSummary>(`/api/v1/sessions/${id}/summary`),
  ]);
  return { owner, detail, summary, sets: mergePending(detail, await setsAlone(id)) };
}

export const pastHereQuery = (id: string) =>
  queryOptions({
    queryKey: ["local-workout", "past", id], // a delete makes all of "local-workout" stale
    queryFn: () => readHere(id),
    gcTime: 0, // each opening reads it again, and never starts from an old copy
  });

/** Under Progress: an accepted fix asks for it again with every other figure (`onSynced`). */
export const pastServerQuery = (id: string) =>
  queryOptions({
    queryKey: [...PROGRESS_KEY, "session", id],
    queryFn: () => readServer(id),
    retry: unlessMissing,
  });

/** A set just stored: shown until the server's next answer, also once it has left this phone. */
function noteOnScreen(id: string, set: LoggedSet): void {
  getQueryClient().setQueryData(
    pastServerQuery(id).queryKey,
    (shown) => shown && { ...shown, sets: newest(shown.sets, [set]) },
  );
}

/** The workout as its sheet shows it, from either place. */
export interface PastWorkout extends PastWorkoutId {
  name: string;
  seconds: number;
  /** Only the sets that count, by exercise in the order done. */
  exercises: PastExercise[];
  /** Working sets, a set of two sides once, and the weight of all of them (spec §5.2). */
  amount: Amount;
  /** Some of it is not on the server. */
  unsent: boolean;
}

export interface PastExercise {
  /** The place in the workout and the lift: one lift may be done twice. */
  key: string;
  slug: string;
  /** The lift as this phone keeps it; undefined: the library has to be asked. */
  lift: ExerciseSummary | undefined;
  sets: { set: LoggedSet; last: LastSet | undefined }[];
}

/** By place and lift; warm-ups first, then by the set's number, its two sides as they were done. */
function exercisesOf(
  sets: LoggedSet[],
  about: (set: LoggedSet) => { lift?: ExerciseSummary; last: LastSet[] },
): PastExercise[] {
  const found = new Map<string, PastExercise>();
  for (const set of sets) {
    const key = `${set.itemId}|${set.slug}`;
    const { lift, last } = about(set);
    const exercise = found.get(key) ?? { key, slug: set.slug, lift, sets: [] };
    const same = set.kind === "working" ? sameSet(last, set.setIndex, set.side) : undefined;
    exercise.sets.push({ set, last: same });
    found.set(key, exercise);
  }
  const warmup = ({ set }: PastExercise["sets"][number]) => (set.kind === "warmup" ? 0 : 1);
  for (const { sets: rows } of found.values()) {
    rows.sort((a, b) => warmup(a) - warmup(b) || a.set.setIndex - b.set.setIndex);
  }
  return [...found.values()];
}

function fromPhone(state: WorkoutState, unsent: boolean): PastWorkout {
  const { items } = state.prepared;
  const lifts = new Map(
    items.flatMap((i) => [...i.substitutes, ...(i.exercise ? [i.exercise] : [])]).map((l) => [l.slug, l]),
  );
  const sets = liveSets(state);
  return {
    id: state.sessionId,
    owner: state.owner,
    name: state.prepared.session_template.workout.name,
    seconds: finishTimeS(state),
    exercises: exercisesOf(sets, ({ itemId, slug }) => {
      const item = items.find((i) => i.item_id === itemId && i.exercise?.slug === slug);
      return { lift: lifts.get(slug), last: item?.last?.sets ?? [] };
    }),
    amount: amountOf(sets),
    unsent,
  };
}

type Here = Awaited<ReturnType<typeof readHere>>;
type Server = Awaited<ReturnType<typeof readServer>>;

function fromServer(server: Server, { waiting, unsent }: Here): PastWorkout {
  const { detail, summary, owner } = server;
  const last = new Map(summary.items.map((item) => [item.exercise_slug, item.last_sets]));
  const sets = liveSets({
    sets: Object.fromEntries(newest(server.sets, waiting).map((set) => [set.id, set])),
  });
  return {
    id: detail.id,
    owner,
    name: detail.workout_name,
    seconds: Math.min(MAX_WORKOUT_S, summary.duration_s),
    exercises: exercisesOf(sets, ({ slug }) => ({ last: last.get(slug) ?? [] })),
    amount: amountOf(sets),
    unsent,
  };
}

/** Undefined while what it needs has not come. */
export function pastWorkout(here: Here | undefined, server: Server | undefined) {
  if (here?.state) return fromPhone(here.state, here.unsent);
  return here && server && fromServer(server, here);
}
