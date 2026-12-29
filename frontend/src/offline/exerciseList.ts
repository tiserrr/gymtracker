// The list of all exercises on this phone, so that Swap and Add find any of them without signal
// (adjust-today design §7). One record in `meta`, kept as Today's figures are (offline/today.ts):
// the server's answer as it came, and beside it what each workout finished on this phone adds that
// the answer does not count. Today.ts changes those when a workout finishes, is fixed or deleted.
//
// Last time's pain and "held for pain" are in it, so it goes with everything else at sign-out, and
// when health consent is withdrawn (`dropStoredPain` in queue.ts).
import type { components } from "../api/schema";
import type { ListedExercise } from "../features/workout/exerciseList";
import { type Fold, listWithFolds } from "../features/workout/rewards";
import { type Ask, isOlder, nowKept } from "./asks";
import { ClearedMeanwhile, clearings } from "./clearings";
import { carried, EXERCISES, getMeta, listed, setMetaSince, staying } from "./db";
import { deletedByUser, onServerAgain } from "./marks";
import { inTurn } from "./queue";
import { finishedWorkouts } from "./today";

export type ExerciseList = components["schemas"]["ExerciseList"];

/** The `exercises` record. */
export interface KeptExercises {
  answer: ExerciseList;
  /** What each workout finished on this device adds that the answer does not count, by session. */
  folds: Record<string, Fold>;
}

/** Keep the answer to `asked`; returns the list as the phone shows it. */
export function keepExerciseList(asked: Ask, answer: ExerciseList): Promise<ListedExercise[]> {
  return inTurn(async () => {
    if (asked.clearing !== clearings()) throw new ClearedMeanwhile();
    const before = await getMeta<KeptExercises>(EXERCISES);
    if (before && isOlder(EXERCISES, asked)) return shown(before);
    await onServerAgain(answer.stacks.map((stack) => stack.session_id), asked.deleted);
    const here = (await finishedWorkouts()).map(({ fold }) => [fold.sessionId, fold] as const);
    const record: KeptExercises = {
      answer,
      folds: carried(
        before?.folds ?? {},
        Object.fromEntries(here),
        (id, fold) => asked.sent.has(id) || listed(answer.stacks, fold),
      ),
    };
    await setMetaSince(asked, EXERCISES, record);
    nowKept(EXERCISES, asked);
    return shown(record);
  });
}

async function shown({ answer, folds }: KeptExercises): Promise<ListedExercise[]> {
  return listWithFolds(answer.exercises, staying(folds, await deletedByUser()));
}

/** The list kept last, with the workouts finished here since; null when none was kept. */
export async function keptExerciseList(): Promise<ListedExercise[] | null> {
  const record = await getMeta<KeptExercises>(EXERCISES);
  return record ? shown(record) : null;
}
