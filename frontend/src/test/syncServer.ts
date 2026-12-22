// A stand-in for the server's sessions and sets, with the rules of
// `backend/src/gymtracker/workouts/sync.py`: last write wins, except that a finished workout stays
// finished until a person reopens it (ADR 0007). `syncServer.test.ts` runs it over the server's
// own table of cases, so the two cannot drift apart.
import type { components } from "../api/schema";
import type { WorkoutState } from "../features/workout/workoutMachine";
import { hear } from "../offline/queue";

type Schemas = components["schemas"];
type SyncIn = Schemas["SyncIn"];
export type SessionRow = Schemas["SessionUpsert"];
export type SetRow = Schemas["SetUpsert"];

const newer = (sent: { client_updated_at: string }, stored: { client_updated_at: string }) =>
  sent.client_updated_at > stored.client_updated_at;

function kept(stored: SessionRow | undefined, { reopens, ...sent }: SessionRow): SessionRow {
  if (!stored) return sent;
  const finishes = stored.status === "active" && sent.status === "finished";
  const stays = stored.status === "finished" && sent.status === "active" && reopens === false;
  if (!newer(sent, stored) && !finishes) return stored;
  const { status, ended_at } = stays ? stored : sent;
  return { ...(newer(sent, stored) ? sent : stored), status, ended_at };
}

export function syncRows() {
  const sessions = new Map<string, SessionRow>();
  const sets = new Map<string, SetRow>();
  return {
    sessions,
    sets,
    sync(body: SyncIn): Schemas["SyncResult"] {
      const accepted_ids: string[] = [];
      const rejected: Schemas["Rejected"][] = [];
      const told = new Set<string>();
      for (const row of body.sessions ?? []) {
        sessions.set(row.id, kept(sessions.get(row.id), row));
        accepted_ids.push(row.id);
        told.add(row.id);
      }
      for (const row of body.sets ?? []) {
        if (!sessions.has(row.session_id)) {
          rejected.push({ id: row.id, code: "unknown_session" });
          continue;
        }
        const old = sets.get(row.id);
        if (!old || newer(row, old)) sets.set(row.id, row);
        accepted_ids.push(row.id);
        told.add(row.session_id);
      }
      const now = [...told].map((id) => sessions.get(id)!);
      return {
        accepted_ids,
        rejected,
        sessions: now.map(({ id, status, ended_at = null }) => ({ id, status, ended_at })),
      };
    },
    /** Whether there was one. */
    remove(id: string): boolean {
      for (const [key, row] of sets) if (row.session_id === id) sets.delete(key);
      return sessions.delete(id);
    },
    /** The answer of GET /sessions/{id}; undefined: not found. */
    detail(id: string) {
      const session = sessions.get(id);
      const live = [...sets.values()].filter((row) => row.session_id === id && !row.deleted);
      return session && { ...session, ended_at: session.ended_at ?? null, sets: live };
    },
  };
}

/** What the server answers when it takes a workout and these sets of it, and has it so. */
export function taken(
  id: string,
  status: "active" | "finished",
  ...setIds: string[]
): Schemas["SyncResult"] {
  const ended_at = status === "finished" ? new Date().toISOString() : null;
  return { accepted_ids: [id, ...setIds], rejected: [], sessions: [{ id, status, ended_at }] };
}

/** The phone hears from a sync that the server has this version of the workout. */
export async function serverHas(state: WorkoutState): Promise<void> {
  const { sessionId, status, endedAt, sessionUpdatedAt: stamp } = state;
  await hear(sessionId, { status, endedAt }, { stamp, reopens: false });
}
