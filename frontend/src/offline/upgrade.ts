// Reading what an older version of the app kept on this device (Review Focus 5): an installed
// app keeps its IndexedDB across updates, so a kept record may lack fields added since. Each
// reader fills them with "nothing known", and every read of these stores goes through one.
// No record is ever dropped for being old.
import type { Today } from "../api/queries";
import type {
  LoggedSet,
  PreparedItem,
  PreparedWorkout,
} from "../features/workout/workoutMachine";
import type { StoredWorkout } from "./db";

/** A record as an older version may have kept it: the fields added since may be missing. */
type Kept<T, Added extends keyof T> = Omit<T, Added> & Partial<Pick<T, Added>>;
type Substitute = PreparedItem["substitutes"][number];
type KeptItem = Omit<Kept<PreparedItem, "marks" | "substitute_marks">, "substitutes"> & {
  substitutes: Kept<Substitute, "reason">[];
};
type KeptPrepared = Omit<Kept<PreparedWorkout, "totals" | "stacks">, "items"> & {
  items: KeptItem[];
};

/** A kept Today answer; versions before the waiting workout kept no week. */
export function readToday(kept: unknown): Today {
  return { week: [], next: null, done_this_week: 0, ...(kept as Partial<Today>) } as Today;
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
 * `rewardedSetId` (they played no reward, so none has been shown).
 */
export function readWorkout(kept: unknown): StoredWorkout {
  const state = kept as Kept<StoredWorkout, "restSetId" | "rewardedSetId">;
  return {
    // Those versions gave a running rest to the last set logged; it keeps going there.
    restSetId: state.phase === "rest" ? state.lastSetId : null,
    rewardedSetId: null,
    ...state,
    prepared: readPrepared(state.prepared),
  };
}

/** A kept logged set; versions before plan 2 could not remove one. */
export function readSet(kept: unknown): LoggedSet {
  return { removed: false, ...(kept as Kept<LoggedSet, "removed">) };
}
