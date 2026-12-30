// A workout nobody went on with for 12 hours (follow-up P13): Today asks whether to finish or to
// discard it. This is what it asks about and what each answer does; the question itself, and the
// second one before a discard, are the screen's. Nothing happens without an answer, and nothing
// if the workout was gone on with since the question.
import { deleteSession } from "../../api/queries";
import { liveSets, reduce, type WorkoutState } from "../workout/workoutMachine";
import { fetchSession, loadWorkout, onPhone, saveChange } from "../workout/workoutStore";

export const LEFT_OPEN_MS = 12 * 60 * 60_000;

/** What the question says of the workout. */
export interface LeftOpen {
  sessionId: string;
  name: string;
  startedAt: number;
  /** The last thing done in it: a set, a fix, a swap. */
  touchedAt: number;
  /** When its last set was done, which is when Finish ends it; null: none, only Discard is left. */
  lastSetAt: number | null;
}

/** The last thing done in a workout, whichever is latest. */
const latest = (times: number[]) => Math.max(...times);

function ofPhone(state: WorkoutState): LeftOpen {
  const { sessionId, sessionUpdatedAt, prepared } = state;
  const startedAt = state.startedAt ?? sessionUpdatedAt;
  const changes = Object.values(state.sets).map((set) => set.updatedAt); // a removed set too
  return {
    sessionId,
    name: prepared.session_template.workout.name,
    startedAt,
    touchedAt: latest([startedAt, sessionUpdatedAt, ...changes]),
    lastSetAt: liveSets(state).at(-1)?.completedAt ?? null,
  };
}

async function ofServer(sessionId: string): Promise<LeftOpen | null> {
  const detail = await fetchSession(sessionId);
  if (detail.status !== "active") return null;
  const ms = (time: string) => new Date(time).getTime();
  const done = detail.sets.map((set) => ms(set.completed_at));
  const changes = detail.sets.map((set) => ms(set.client_updated_at));
  return {
    sessionId,
    name: detail.workout_name,
    startedAt: ms(detail.started_at),
    touchedAt: latest([ms(detail.started_at), ms(detail.client_updated_at), ...changes]),
    lastSetAt: done.length > 0 ? latest(done) : null,
  };
}

/**
 * The open workout Today offers to resume, if it has been left open: this phone's copy, else the
 * server's, which is only read, not kept here. Null: it was touched in the last 12 hours, or is over.
 */
export async function leftOpen(sessionId: string, now: number): Promise<LeftOpen | null> {
  const here = await onPhone(sessionId);
  if (here && here.status !== "active") return null;
  const open = here ? ofPhone(here) : await ofServer(sessionId);
  return open && now - open.touchedAt >= LEFT_OPEN_MS ? open : null;
}

/** It was gone on with, finished or deleted since the question: the answer no longer fits. */
export class GoneOnWith extends Error {}

/** As `asked`, looked at again right before the answer is carried out. */
async function stillLeftOpen(asked: LeftOpen, now: number): Promise<LeftOpen> {
  const open = await leftOpen(asked.sessionId, now);
  if (open?.touchedAt !== asked.touchedAt) throw new GoneOnWith();
  return open;
}

/** "Finish it": with the sets that were logged, at the time of the last one, not now. */
export async function finishLeftOpen(asked: LeftOpen, now: number): Promise<WorkoutState> {
  const { lastSetAt } = await stillLeftOpen(asked, now);
  if (lastSetAt === null) throw new Error("no set to finish it with");
  const open = await loadWorkout(asked.sessionId);
  await saveChange(null, open); // as the workout screen does when it opens
  if (open.status === "finished") return open; // every set was logged: opening it finishes it
  // The rest after the last set never ended: nobody knows how long it was.
  const done = reduce({ ...open, restSetId: null }, { type: "FINISH" }, lastSetAt);
  await saveChange(open, done);
  return done;
}

/** "Discard": the workout and its sets are deleted. The screen has asked twice. */
export async function discardLeftOpen(asked: LeftOpen, now: number): Promise<void> {
  await stillLeftOpen(asked, now);
  await deleteSession(asked.sessionId);
}
