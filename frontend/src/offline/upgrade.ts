// Reading what an older version of the app kept on this device: an installed app keeps its
// IndexedDB across updates, so a kept record may lack fields added since. Each reader fills them
// with "nothing known", and every read of these stores goes through one.
// No record is ever dropped for being old.
import type { Today } from "../api/queries";
import type {
  Block,
  LoggedSet,
  Member,
  PlannedChange,
  PlannedSet,
  PreparedItem,
  PreparedWorkout,
} from "../features/workout/workoutMachine";
import type { OfflineDB, StoredWorkout } from "./db";
import { userIn } from "./owner";
import type { KeptToday } from "./today";

/** A record as an older version may have kept it: the fields added since may be missing. */
type Kept<T, Added extends keyof T> = Omit<T, Added> & Partial<Pick<T, Added>>;
type Substitute = PreparedItem["substitutes"][number];
type KeptItem = Omit<Kept<PreparedItem, "marks" | "substitute_marks">, "substitutes"> & {
  substitutes: Kept<Substitute, "reason" | "held">[];
};
type KeptPrepared = Omit<Kept<PreparedWorkout, "totals" | "stacks" | "pace">, "items"> & {
  items: KeptItem[];
};
type KeptMember = Omit<Kept<Member, "skipped" | "eachSide" | "typedKg" | "before">, "sets"> & { sets: Kept<PlannedSet, "adjusted">[] };
type KeptBlock = Omit<Block, "members"> & {
  members: KeptMember[];
  /** Older versions skipped a whole block, a superset with both its exercises. */
  skipped?: Member["skipped"];
};
type KeptWorkout = Omit<
  Kept<StoredWorkout, "restSetId" | "rewardedSetId" | "exercises">,
  "blocks" | "plannedChanges"
> & {
  blocks: KeptBlock[];
  /** Older versions offered a skip as a change to the plan. */
  plannedChanges: (PlannedChange | { type: "skip"; itemId: string })[];
};

/** A kept Today answer; older versions kept no week, or not which sessions it counts. */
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
 * The `today` record; older versions kept only the answer and its date. `finished` is then null: not
 * known, and filled in from this phone by offline/today.ts.
 */
export function readKeptToday(
  kept: unknown,
): Omit<KeptToday, "finished"> & { finished: KeptToday["finished"] | null } {
  const record = kept as Kept<KeptToday, "finished">;
  return { finished: null, ...record, today: readToday(record.today) };
}

/** The server's defaults, for a prepared workout from before it said the user's own. */
const USUAL_PACE = { seconds_per_rep: 3, setup_s: 60 };

/**
 * A kept prepared workout; older versions kept no marks, totals or stacks, and for a substitute
 * neither its reason nor whether it is held (then it counts as not held). Totals stay null ("not
 * known", never zero): a zero would make the next workout win the first plates. Without the user's
 * timings it gets the usual ones.
 */
export function readPrepared(kept: unknown): PreparedWorkout {
  const prepared = kept as KeptPrepared;
  return {
    ...prepared,
    totals: prepared.totals ?? null,
    stacks: prepared.stacks ?? [],
    pace: prepared.pace ?? USUAL_PACE,
    items: prepared.items.map((item) => ({
      marks: null,
      substitute_marks: {},
      ...item,
      substitutes: item.substitutes.map((sub) => ({ reason: null, held: null, ...sub })),
    })),
  };
}

/** An older version's swap kept the planned lift's weight as the plan's: it was never the new one's. */
const withoutPlanWeight = (set: PlannedSet): PlannedSet => ({ ...set, planWeightKg: null });

/**
 * A kept workout (without its sets); older versions kept no `restSetId` and no `rewardedSetId`
 * (they played no reward, so none has been shown), or did not mark a planned set the user changed:
 * each one then counts as changed, so its figures stay exactly as kept. What they kept as skipped
 * goes to each exercise of the block, and is no longer a change to offer for the plan. Without
 * `exercises` it is from a version that could only swap to a substitute.
 */
export function readWorkout(kept: unknown): StoredWorkout {
  const state = kept as KeptWorkout;
  return {
    // Those versions gave a running rest to the last set logged; it keeps going there.
    restSetId: state.phase === "rest" ? state.lastSetId : null,
    rewardedSetId: null,
    exercises: {},
    ...state,
    prepared: readPrepared(state.prepared),
    plannedChanges: state.plannedChanges.filter((change) => change.type !== "skip"),
    blocks: state.blocks.map(({ skipped = null, ...block }) => ({
      ...block,
      members: block.members.map((m) => {
        const sets = m.sets.map((set) => ({ adjusted: true, ...set }));
        const oldSwap = !state.exercises && m.slug !== m.plannedSlug;
        return {
          skipped,
          eachSide: null,
          typedKg: null,
          before: null,
          ...m,
          sets: oldSwap ? sets.map(withoutPlanWeight) : sets,
        };
      }),
    })),
  };
}

/** A kept logged set; older versions could not remove one. */
export function readSet(kept: unknown): LoggedSet {
  return { removed: false, ...(kept as Kept<LoggedSet, "removed">) };
}

/** In `meta`: what older versions kept has been given its owner. */
export const OWNERS_GIVEN = "owners-given";

/**
 * Older versions did not note whose a workout is. Once, before anything is read, each one
 * is given to the user this phone remembers; with nobody remembered it stays nobody's: kept, but
 * not shown or sent (offline/owner.ts). What turns up without an owner after that is given to no
 * one: it may be of someone who has signed out.
 */
export async function giveOwners(database: OfflineDB): Promise<void> {
  const tx = database.transaction(["sessions", "meta"], "readwrite");
  tx.done.catch(() => undefined); // what failed is thrown below
  const meta = tx.objectStore("meta");
  if (await meta.get(OWNERS_GIVEN)) return;
  const owner = await userIn(meta);
  if (owner) {
    for await (const cursor of tx.objectStore("sessions")) {
      await cursor.update({ ...cursor.value, state: { owner, ...cursor.value.state } });
    }
  }
  await meta.put(true, OWNERS_GIVEN);
  await tx.done;
}
