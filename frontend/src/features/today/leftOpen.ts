// A workout nobody went on with for 12 hours (follow-up P13): Today asks whether to finish or to
// discard it. This is what it asks about and what each answer does; the question itself, and the
// second one before a discard, are the screen's. Nothing happens without an answer, and nothing
// if the workout was gone on with since the question.
//
// It may have been gone on with on another device, which this phone's own copy does not say. So the
// server is asked each time, before the question and again before the answer is carried out. Without
// an answer from it everything here rejects: Today then offers Resume, as always.
import { ApiErrorClass } from "../../api/client";
import { deleteSession } from "../../api/queries";
import { setsAlone } from "../../offline/queue";
import { liveSets, type LoggedSet, reduce, type WorkoutState } from "../workout/workoutMachine";
import {
  fetchSession,
  fromServer,
  loadWorkout,
  mergePending,
  onPhone,
  saveChange,
} from "../workout/workoutStore";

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

type Detail = Awaited<ReturnType<typeof fetchSession>>;

const ms = (time: string) => new Date(time).getTime();
const lastOf = (sets: Record<string, LoggedSet>) => liveSets({ sets }).at(-1)?.completedAt ?? null;

/** The last thing done in this phone's copy; a set taken away counts too. */
function touchedHere(state: WorkoutState): number {
  const changes = Object.values(state.sets).map((set) => set.updatedAt);
  return Math.max(state.startedAt ?? 0, state.sessionUpdatedAt, ...changes);
}

function touchedThere(detail: Detail): number {
  const changes = detail.sets.map((set) => ms(set.client_updated_at));
  return Math.max(ms(detail.started_at), ms(detail.client_updated_at), ...changes);
}

/** The server's copy; null: it has none, so no other device has one either. */
async function there(sessionId: string): Promise<Detail | null> {
  try {
    return await fetchSession(sessionId);
  } catch (error) {
    if (error instanceof ApiErrorClass && error.status === 404) return null;
    throw error;
  }
}

/** What both copies say together. `behind`: another device did the last thing. Null: it is over. */
async function look(sessionId: string): Promise<{ open: LeftOpen; behind: boolean } | null> {
  const here = await onPhone(sessionId);
  if (here && here.status !== "active") return null;
  const id = here?.sessionId ?? sessionId;
  const detail = await there(id);
  if (!detail) {
    if (!here) return null;
    const open = {
      sessionId: id,
      name: here.prepared.session_template.workout.name,
      startedAt: here.startedAt ?? here.sessionUpdatedAt,
      touchedAt: touchedHere(here),
      lastSetAt: lastOf(here.sets),
    };
    return { open, behind: false };
  }
  if (detail.status !== "active") return null;
  const hereAt = here ? touchedHere(here) : 0;
  const thereAt = touchedThere(detail);
  const behind = thereAt > hereAt;
  // Behind, a set the server has not got may be one taken away there: only those still to send count.
  const own = here && !behind ? Object.values(here.sets) : await setsAlone(id);
  const sets = Object.fromEntries(mergePending(detail, own).map((set) => [set.id, set]));
  const open = {
    sessionId: id,
    name: detail.workout_name,
    startedAt: ms(detail.started_at),
    touchedAt: Math.max(hereAt, thereAt),
    lastSetAt: lastOf(sets),
  };
  return { open, behind };
}

/**
 * The open workout Today offers to resume, if it has been left open; looking changes nothing.
 * Null: it was touched in the last 12 hours, on any device, or is over.
 */
export async function leftOpen(sessionId: string, now: number): Promise<LeftOpen | null> {
  const found = await look(sessionId);
  return found && now - found.open.touchedAt >= LEFT_OPEN_MS ? found.open : null;
}

/** It was gone on with, finished or deleted since the question: the answer no longer fits. */
export class GoneOnWith extends Error {}

/** As `asked`, looked at again right before the answer is carried out. */
async function stillLeftOpen(asked: LeftOpen) {
  const found = await look(asked.sessionId);
  if (found?.open.touchedAt !== asked.touchedAt) throw new GoneOnWith();
  return found;
}

/** "Finish it": with the sets that were logged, at the time of the last one, not now. */
export async function finishLeftOpen(asked: LeftOpen): Promise<WorkoutState> {
  const { open: { sessionId, lastSetAt }, behind } = await stillLeftOpen(asked);
  if (lastSetAt === null) throw new Error("no set to finish it with");
  // Behind another device, this phone's copy would undo its swaps and lack its sets.
  const open = behind ? (await fromServer(sessionId)).state : await loadWorkout(sessionId);
  await saveChange(null, open); // as the workout screen does when it opens
  if (open.status === "finished") return open; // every set was logged: opening it finishes it
  // The rest after the last set never ended: nobody knows how long it was.
  const done = reduce({ ...open, restSetId: null }, { type: "FINISH" }, lastSetAt);
  await saveChange(open, done);
  return done;
}

/** "Discard": the workout and its sets are deleted. The screen has asked twice. */
export async function discardLeftOpen(asked: LeftOpen): Promise<void> {
  await stillLeftOpen(asked);
  await deleteSession(asked.sessionId);
}
