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
import { sessionSent, setsAlone } from "../../offline/queue";
import { countUnsaved } from "../../offline/unsaved";
import { liveSets, type LoggedSet, reduce, type WorkoutState } from "../workout/workoutMachine";
import {
  fetchSession,
  fromServer,
  mergePending,
  onPhone,
  onSteps,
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
const byId = (sets: LoggedSet[]) => Object.fromEntries(sets.map((set) => [set.id, set]));
const lastOf = (sets: LoggedSet[]) => liveSets({ sets: byId(sets) }).at(-1)?.completedAt ?? null;

/** The last change to the workout itself (its swaps and added sets), not to a set logged in it. */
const changedHere = (state: WorkoutState) => Math.max(state.startedAt ?? 0, state.sessionUpdatedAt);

/** The server's copy; null: it has none. */
async function there(sessionId: string): Promise<Detail | null> {
  try {
    return await fetchSession(sessionId);
  } catch (error) {
    if (error instanceof ApiErrorClass && error.status === 404) return null;
    throw error;
  }
}

interface Found {
  open: LeftOpen;
  /** Its sets: the server's, with those that wait on this phone. */
  sets: LoggedSet[];
  /** This phone's copy, unless the server's has newer swaps or added sets. */
  here: WorkoutState | null;
}

/** What this phone and the server have of a workout, together. Null: it is over. */
async function look(sessionId: string): Promise<Found | null> {
  // The newest is then only in this tab. It is tried again every few seconds.
  if (countUnsaved() > 0) throw new Error("not stored on this phone yet");
  const here = await onPhone(sessionId);
  if (here && here.status !== "active") return null;
  const id = here?.sessionId ?? sessionId;
  const detail = await there(id);
  if (detail && detail.status !== "active") return null;
  const waiting = await setsAlone(id);
  if (!detail) {
    // Never sent, or deleted on another device: then something of it had been sent.
    const all = Object.keys(here?.sets ?? {}).length;
    if (!here || waiting.length < all || (await sessionSent(id))) return null;
  }
  // A set that neither waits here nor is on the server was taken away on another device.
  const sets = detail ? mergePending(detail, waiting) : waiting;
  const theirs = detail ? ms(detail.client_updated_at) : 0;
  const ours = here ? changedHere(here) : 0;
  const touched = [...sets, ...Object.values(here?.sets ?? {})].map((set) => set.updatedAt);
  const open = {
    sessionId: id,
    name: detail?.workout_name ?? here!.prepared.session_template.workout.name,
    startedAt: detail ? ms(detail.started_at) : here!.startedAt!,
    touchedAt: Math.max(ours, theirs, ...touched),
    lastSetAt: lastOf(sets),
  };
  return { open, sets, here: theirs > ours ? null : here };
}

/**
 * The open workout Today offers to resume, if it has been left open; looking changes nothing.
 * Null: it was touched in the last 12 hours, on any device, or is over.
 * A set only taken away on another device is no touch: the server does not send what was removed.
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

/**
 * "Finish it": with the sets that were logged, at the time of the last one, not now. What is returned
 * is right. This phone's stored copy may still have a set that another device took away, until it is
 * tidied away: the screen shows what is returned.
 */
export async function finishLeftOpen(asked: LeftOpen): Promise<WorkoutState> {
  const { open: { sessionId, lastSetAt }, sets, here } = await stillLeftOpen(asked);
  if (lastSetAt === null) throw new Error("no set to finish it with");
  const open = here
    ? { ...here, sets: byId(onSteps(here, sets)) }
    : (await fromServer(sessionId)).state;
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
