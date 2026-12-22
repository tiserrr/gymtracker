// Reading what an older version of the app kept on this device (Review Focus 5): an installed
// app keeps its IndexedDB across updates, so a kept record may lack fields added since. Each
// reader fills them with "nothing known", and every read of these stores goes through one.
// No record is ever dropped for being old.
import type { Me } from "../api/client";
import type { Today } from "../api/queries";
import type {
  Block,
  LoggedSet,
  Member,
  PlannedSet,
  PreparedItem,
  PreparedWorkout,
  WorkoutState,
} from "../features/workout/workoutMachine";
import { legacyKeys, type OfflineDB, type StoredWorkout } from "./db";
import type { KeptToday } from "./today";

/** A record as an older version may have kept it: the fields added since may be missing. */
type Kept<T, Added extends keyof T> = Omit<T, Added> & Partial<Pick<T, Added>>;
type Substitute = PreparedItem["substitutes"][number];
type KeptItem = Omit<Kept<PreparedItem, "marks" | "substitute_marks">, "substitutes"> & {
  substitutes: Kept<Substitute, "reason">[];
};
type KeptPrepared = Omit<Kept<PreparedWorkout, "totals" | "stacks">, "items"> & {
  items: KeptItem[];
};
type KeptBlock = Omit<Block, "members"> & {
  members: (Omit<Member, "sets"> & { sets: Kept<PlannedSet, "adjusted">[] })[];
};
type KeptWorkout = Omit<Kept<StoredWorkout, "restSetId" | "rewardedSetId">, "blocks"> & {
  blocks: KeptBlock[];
};

/**
 * A kept Today answer; versions before the waiting workout kept no week, and versions before
 * plan 3 not which sessions it counts.
 */
export function readToday(kept: unknown): Today {
  return {
    week: [],
    next: null,
    done_this_week: 0,
    done_sessions: [],
    rotated_from: null,
    ...(kept as Partial<Today>),
  } as Today;
}

/**
 * The `today` record; versions before plan 3 kept only the answer and its date. `finished` is then
 * null: not known, and filled in from this phone by offline/today.ts.
 */
export function readKeptToday(
  kept: unknown,
): Omit<KeptToday, "finished"> & { finished: KeptToday["finished"] | null } {
  const record = kept as Kept<KeptToday, "finished" | "gone">;
  return { finished: null, gone: {}, ...record, today: readToday(record.today) };
}

/**
 * A kept prepared workout; versions before plan 2 kept no marks, totals or stacks, and no reason
 * for a substitute. Totals stay null ("not known", never zero): a zero would make the next
 * workout win the first plates.
 */
export function readPrepared(kept: unknown): PreparedWorkout {
  const prepared = kept as KeptPrepared;
  return {
    ...prepared,
    totals: prepared.totals ?? null,
    stacks: prepared.stacks ?? [],
    items: prepared.items.map((item) => ({
      marks: null,
      substitute_marks: {},
      ...item,
      substitutes: item.substitutes.map((sub) => ({ reason: null, ...sub })),
    })),
  };
}

/**
 * A kept workout (without its sets); versions before plan 2 kept no `restSetId` and no
 * `rewardedSetId` (they played no reward, so none has been shown). Versions before the sets
 * that follow the set before did not mark a planned set the user changed: each one counts as
 * changed, so its figures stay exactly as kept.
 */
export function readWorkout(kept: unknown): StoredWorkout {
  const state = kept as KeptWorkout;
  return {
    // Those versions gave a running rest to the last set logged; it keeps going there.
    restSetId: state.phase === "rest" ? state.lastSetId : null,
    rewardedSetId: null,
    ...state,
    prepared: readPrepared(state.prepared),
    blocks: state.blocks.map((block) => ({
      ...block,
      members: block.members.map((m) => ({
        ...m,
        sets: m.sets.map((set) => ({ adjusted: true, ...set })),
      })),
    })),
  };
}

/** A kept logged set; versions before plan 2 could not remove one. */
export function readSet(kept: unknown): LoggedSet {
  return { removed: false, ...(kept as Kept<LoggedSet, "removed">) };
}

/** In `meta`: what older versions kept has been given its owner. */
export const OWNERS_GIVEN = "owners-given";

/**
 * Versions before plan 3 did not note whose a workout is. Once, before anything is read, each one
 * is given to the user this phone remembers; with nobody remembered it stays nobody's: kept, but
 * not shown or sent (offline/owner.ts). What turns up without an owner after that is given to no
 * one: it may be of someone who has signed out.
 */
export async function giveOwners(database: OfflineDB): Promise<void> {
  const tx = database.transaction(["sessions", "sets", "meta"], "readwrite");
  const meta = tx.objectStore("meta");
  if (await meta.get(OWNERS_GIVEN)) return;
  const legacy = legacyKeys();
  for (const key of legacy) {
    const saved = readLegacy(localStorage.getItem(key)!);
    if (!saved) continue;
    const { sets, ...state } = saved;
    const id = state.sessionId;
    const status = { synced: 0, failed: null, renamed: false } as const;
    await tx.objectStore("sessions").put({ id, state, ...status });
    for (const set of Object.values(sets)) {
      await tx.objectStore("sets").put({ id: set.id, sessionId: id, set, ...status });
    }
  }
  const owner = ((await meta.get("me")) as Me | undefined)?.id;
  if (owner) {
    for await (const cursor of tx.objectStore("sessions")) {
      await cursor.update({ ...cursor.value, state: { owner, ...cursor.value.state } });
    }
    for await (const cursor of tx.objectStore("sets")) {
      await cursor.update({ owner, ...cursor.value });
    }
  }
  await meta.put(true, OWNERS_GIVEN);
  await tx.done;
  for (const key of legacy) localStorage.removeItem(key); // only once IndexedDB has it
}

/** A workout as the first version kept it, in localStorage; null: unreadable, nothing to rescue. */
function readLegacy(kept: string): WorkoutState | null {
  try {
    const saved = JSON.parse(kept) as { version: number; state: WorkoutState };
    return saved.version === 1 ? saved.state : null;
  } catch {
    return null;
  }
}
