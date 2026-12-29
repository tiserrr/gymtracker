# Adjust today, sets, skip and swap: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A workout can bend to the day: leave out a body part before Start, change sets on the main screen, swap to any exercise (also offline), and log one-sided work correctly.

**Architecture:** Every rule lives in the pure reducer `workoutMachine.ts`; the screens only send events. The phone keeps one short list of all exercises, from one new signed-in endpoint, beside its prepared workouts. An exercise swapped in or added is copied into the workout's own state, so a started workout never depends on that list.

**Tech Stack:** Python 3.13, FastAPI, SQLAlchemy, PostgreSQL with row-level security; React, TypeScript, TanStack Query, IndexedDB (`idb`), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-29-adjust-today-design.md` (called "the design" here). Pictures: `docs/design/redesign/screens/`, their source with the exact words in `docs/design/redesign/source/adjust.js`.

## Who does what

One new chat per row, one after the other, all in the worktree and branch `adjust-today`. The building chat starts its own reviewer: a fresh subagent on the model named here, which gets the design, this plan and the commits. The leading chat checks each result.

| Chat | Plan tasks | Builder | Reviewer |
|---|---|---|---|
| 1 Skip and sets | 1, 2 | Opus | Opus |
| 2 Exercise list on the phone | 3 | Opus | Opus, with a security check |
| 3 Swap and add rules | 4 | Opus | Opus |
| 4 Screens, browser tests, older specs | 5, 6, 7 | Sonnet | Opus |
| Final review | 8 | Opus, new to the code | Opus, a second one, checks any fixes |

## Global Constraints

- The design wins over this plan. If they disagree, stop and say so.
- Leaving out or skipping never becomes a plan change. A logged set is never lost. Nothing here needs signal once the phone has its copies.
- No new snapshot field, no database migration, no new IndexedDB store or version.
- Workouts and answers kept by the version now live must open. Every kept record goes through `frontend/src/offline/upgrade.ts`.
- The repo is public: invented data only in tests, fixtures, commits and messages. No real training plan, health detail, address or domain. Nothing about pain in logs.
- A new route needs a cross-user test. Row-level security is never bypassed.
- Every string on screen comes from `frontend/src/i18n/en.json`. Buttons in the workout are at least 44 px high. Brass `#E0BE52` only for what was earned.
- Undo toasts use `showNotice` (6 seconds). A second tap before the screen is drawn again acts once.
- Test first. One commit per plan task, and further ones for what the review finds; messages end `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` (with the model that built it). No push.
- Before each commit: lint, format and types of the side changed, and the tests of what changed and of what uses it. Task 3 touches shared offline storage: the whole frontend suite, and the backend tests named there.
- One heavy run at a time on this Mac: every test run, `mypy` and `make check` as `lockf -k /tmp/gymtracker-tests.lock nice <command>`, also where a step below says only `nice`. Before it, `pgrep -f 'pytest|vitest|playwright'` must show nothing. Browser tests: only the files named, with `--no-deps --workers=2`. Frontend needs Node 22 (`source ~/.nvm/nvm.sh; nvm use 22`). Backend tests use their own temporary containers, removed with their volumes afterwards.
- Each chat ends with `.superpowers/sdd/2026-12-29-adjust-today/handoff-task-<chat>.md` (not committed): what was built, choices made, names that differ from this plan, open points, what the review found and what was done, checks run and not run.

## Review Focus

1. **The app updates in the middle of a workout** that has a skipped superset or an old swap: it opens, the same exercises are out, no weight moves to another exercise. (Tasks 1 and 4)
2. **A fast second tap** on − Set, Skip or Swap: one set or one exercise goes, not two. (Tasks 1, 2 and 5)
3. **A workout with a swap or an added exercise is opened on another device:** its sets are there, and none already done is asked for again. (Task 4)
4. **Signing out or withdrawing consent while the exercise list is on its way:** the late answer is not kept. (Task 3)
5. **The phone has no exercise list yet** (first start after the update, no signal): Swap still offers "Suggested" and "In your plan", and says why search is empty. (Task 5)

## Decisions made while planning

- **An uneven one-sided exercise** (right 4, left 3) is normally stored as three "each" sets and one "right" set, so losing the sides gives 4. When the plan has separate right and left sets, the sets not started of the side with fewer left are dropped, and the rest are numbered on without a gap. What is saved to the plan is worked out from the whole plan item, not from what was left that day; in that layout a set removed by hand is not offered as well.
- **− Set** is off when the last set is logged, also if an earlier one was taken out again: removing from the middle would shift the numbers of sets already sent.
- **Saving a swap in a lighter (deload) week** is not offered if it changes the sides or the kind of target: that week shows fewer sets than the plan has, so the hidden ones could not be changed with it. A plain swap is offered as today.
- **A swap saved to the plan** clears the planned weight, as the plan editor does; a weight typed in the check is saved instead.
- **Not offered for the plan:** a swap or set change of an exercise that was skipped, and an added exercise that was skipped or has no logged set. A swapped exercise not reached before "Finish workout now" is still offered, as today.
- **Search on the phone** finds the start of any word in a name or other name. Typing errors are not guessed, unlike the server's search.

## File map

| File | Responsibility | Tasks |
|---|---|---|
| `frontend/src/features/workout/workoutMachine.ts` | Events and rules | 1, 2, 4, 6 |
| `frontend/src/features/workout/exerciseSwap.ts` (new) | Pure: sides, targets and first figures of a swapped or added exercise | 4 |
| `frontend/src/features/workout/predict.ts` (new) | Pure: seconds an exercise takes, as `training/prediction.py` | 4 |
| `frontend/src/features/workout/exerciseList.ts` (new) | Pure: list types, search, fallback from prepared workouts | 3 |
| `frontend/src/features/workout/adjustToday.ts` (new) | Pure: body parts, rows and state of the sheet | 6 |
| `frontend/src/offline/exerciseList.ts` (new) | Keeping and reading the list | 3 |
| `frontend/src/features/workout/ExercisePicker.tsx` (new) | List, search and check, for Swap and Add | 5 |
| `frontend/src/features/workout/AdjustSheet.tsx` (new) | The Adjust today sheet | 6 |
| `backend/src/gymtracker/workouts/exercise_list.py` (new) | The endpoint's answer | 3 |
| `planOps.ts`, `rewards.ts`, `workoutStore.ts`, `offline/upgrade.ts` | Follow the new state | 1, 3, 4 |
| `LiftField`, `RestField`, `AllSets`, `FinishSummary`, `WorkoutScreen`, `TodayScreen` | Buttons and sheets | 1, 2, 5, 6 |

Paths without a folder are in `frontend/src/features/workout/`.

---

### Task 1: Skip goes to the next exercise

**Files:** modify `workoutMachine.ts`, `planOps.ts`, `rewards.ts` (`setsDone`), `AllSets.tsx`, `FinishSummary.tsx`, `WorkoutScreen.tsx`, `offline/upgrade.ts`, `i18n/en.json`, `e2e/helpers.ts` (`skipExercises`: the sheet now closes after each skip). Add `offline/kept/workout-before-member-skip.json` (invented; a skipped superset, `plannedChanges` with a skip). Tests beside each file.

**Interfaces, produces:**

```ts
interface Member { /* as before, plus */ skipped: null | "user" | "unlogged" }   // Block.skipped is gone
export function isOut(block: Block): boolean            // every member is skipped
// itemId is a MEMBER id everywhere (for a single exercise it equals the block id)
| { type: "SKIP_ITEM"; itemId?: string }                // default: the exercise on screen
| { type: "UNSKIP_ITEM"; itemId: string }
// PlannedChange and ExpressedChange lose "skip"
export function skipWithUndo(t: TFunction, onEvent: (event: UiEvent) => void, exercise: { itemId: string; name: string }): void  // AllSets.tsx
```

- [ ] **Step 1: Write the failing reducer tests** in `workoutMachine.test.ts`

```ts
test("skipping one half of a superset leaves the partner with its rounds and rest", () => {
  // superset of face_pull and lateral_raise, 3 rounds, rest 60; skip face_pull
  expect(sets.map((s) => s.slug)).toEqual(["lateral_raise", "lateral_raise", "lateral_raise"]);
  expect(restAfterFirstRound).toBe(60_000);
});
test("skipping the last member of a round still gives the round's rest");   // skip lateral_raise: rest after face_pull
test("skip mid-round: the partner's set of this round comes next");
test("skipping a started exercise leaves out only the sets not logged");
test("skipping the last thing to do finishes, and bringing it back reopens");
test("finishing early marks only the members without a set as unlogged");
```

- [ ] **Step 2: Write the failing tests around it**

```ts
// planOps.test.ts
test("a skipped exercise is never offered, nor its swap or set changes", () => {
  expect(planOps(state)).toEqual({ ops: [], changes: [] });
});
test("skipping does not disturb the order offered for moved exercises");
// upgrade.test.ts, Review Focus 1
test("a workout kept with a skipped superset opens with both members skipped", () => {
  const read = readWorkout(kept);
  expect(read.blocks[1]!.members.map((m) => m.skipped)).toEqual(["user", "user"]);
  expect(read.blocks[1]).not.toHaveProperty("skipped");
  expect(read.plannedChanges).toEqual([]);
});
// WorkoutScreen.test.tsx
test("Skip closes All sets, shows the next exercise and can be undone");  // text "Skipped Bench press", button "Undo"
test("Skip in a superset names and skips only the exercise on screen");
test("two taps on Skip before the next render skip one exercise");      // Review Focus 2
test("skipping the last exercise shows the toast on Finish, and Undo goes back to it");
// AllSets.test.tsx: "each skipped member of a superset has its own Bring back"
// FinishSummary.test.tsx: "with only skips there is no question about the plan"
// rewards.test.ts: "sets of a skipped member do not count towards the total"
```

- [ ] **Step 3: Run them.** `cd frontend && nice pnpm vitest run src/features/workout src/offline/upgrade.test.ts`. Expected: the new ones fail.
- [ ] **Step 4: Move `skipped` to the member** in the reducer. `findCursor`, `restAfter` ("later in this round" counts only members not skipped), `timeLeftS`, `setsDone` and `ended` look at the member. `moveItem` and "Do this exercise later" stay per block and use `isOut`.
- [ ] **Step 5: Stop offering skips.** `planOps` makes no delete op from a skip; an item is left alone for members with `skipped === "user"`, and skipped blocks keep their place when moves are worked out. Remove `summary.change_skip` and its uses.
- [ ] **Step 6: Read old records.** `readWorkout`: the block's `skipped` goes to each member that has none; drop "skip" from `plannedChanges`.
- [ ] **Step 7: Screens.** All sets says "Change" with the name of the exercise on screen; Skip there closes the cover, then `skipWithUndo`. The screen always sends `itemId`, so a late second tap cannot skip the next exercise. New strings: `workout.skipped_named` "Skipped {{name}}". "Nothing logged yet" lists skipped members, not blocks. The restored toast and the focus follow `removeWithUndo`.
- [ ] **Step 8: Run the same command, then `pnpm lint && pnpm typecheck`.** Expected: all pass.
- [ ] **Step 9: Commit** `feat(workout): skip goes to the next exercise, and never changes the plan`

---

### Task 2: Sets on Lift and Rest

**Files:** modify `workoutMachine.ts`, `LiftField.tsx`, `RestField.tsx`, `AllSets.tsx`, `WorkoutScreen.tsx`, `format.ts`, `styles/workout.css`, `i18n/en.json`. Tests beside them. Pictures: `lift-sets-phone`, `lift-sets-small-phone`, `lift-sets-superset-phone`, `rest-one-more-phone`, `lift-one-side-phone`, `allsets-end-phone`.

**Interfaces**
- Consumes: `Member.skipped`, `skipWithUndo` (Task 1).
- Produces:

```ts
| { type: "ADD_SET"; setKey: string; blockId?: string }     // default: currentBlockIndex, as today
| { type: "REMOVE_SET"; blockId?: string }
| { type: "PUT_BACK_SET"; blockId: string; sets: PlannedSet[] }   // Undo: one per member, in order
export function lastSetAction(state: WorkoutState): "remove" | "skip" | null      // what − Set does now; null: disabled
export function canAddSet(state: WorkoutState, blockId: string): boolean          // MAX_GROUP_ROUNDS
export function oneMoreBlock(state: WorkoutState): Block | null                   // Rest's "One more set"
```

- [ ] **Step 1: Write the failing reducer tests**

```ts
test("one more set after the last set goes to the exercise just done and comes next, while the rest goes on", () => {
  // bench 3 sets all logged, resting, curl is next
  const more = reduce(resting, { type: "ADD_SET", setKey: "x", blockId: oneMoreBlock(resting)!.id }, now);
  expect(currentStep(more)).toMatchObject({ slug: "bench_press", number: 4, count: 4 });
  expect([more.phase, more.restEndsAt]).toEqual(["rest", resting.restEndsAt]);
});
test("one more round after a superset's last round");
test("no 'one more' after a warm-up, mid-exercise, at 20 rounds, or once it was added");
test("lastSetAction: 'remove' with 2 or 3 sets and the last not logged");
test("lastSetAction: 'skip' with one set and nothing logged");
test("lastSetAction: null on a warm-up, with one side of the last set logged, and with a partner's set of the last round logged");
test("removing the last set left moves on; PUT_BACK_SET returns to it with its figures", () => {
  expect(currentStep(back)).toEqual(currentStep(before));
  expect(back.plannedChanges).toEqual(before.plannedChanges);
});
test("removing the last set of the workout finishes it, and PUT_BACK_SET reopens it");
```

- [ ] **Step 2: Write the failing screen tests**

```ts
// LiftField.test.tsx
test("− Set and + Set change the count");              // names "One set fewer", "One set more"; "Set 1 of 4"
test("they are not shown on a warm-up set");
test("one side at a time says 'Right side' and 'Set 2 of 3, left is next'; the second side 'Left side' and 'Set 2 of 3'");
// WorkoutScreen.test.tsx
test("removing the last set left says 'Removed a set' with Undo");   // no toast while sets are left
test("two taps on − Set before the next render take one set");      // Review Focus 2
test("− Set on a single set skips the exercise and says so");
// RestField.test.tsx: "One more set" / "One more round" with "Last set done" and the exercise's name; gone once tapped
// AllSets.test.tsx: neither "Add a set" nor "Remove the last set" during the workout; "Add a set" stays after Finish
```

- [ ] **Step 3: Run** `nice pnpm vitest run src/features/workout`. Expected: the new ones fail.
- [ ] **Step 4: Implement the reducer.** `PUT_BACK_SET` puts the sets back at the end, drops the newest `remove_set` change of that block, reopens a finished workout, and is refused if a set with the same key is there. Allow it after Finish and when empty.
- [ ] **Step 5: Implement the screens** from the pictures. The buttons sit beside the set line, 44 px high; the set line takes two lines (side or partner under or over the number), also on the small phone. One tap acts once: compare the step's key and set count with `latest.current`, as `setDone` does.
- [ ] **Step 6: Run the same command, `pnpm lint && pnpm typecheck`, and compare each screen with its picture** at 390 and 375 px. Expected: all pass, no text cut off.
- [ ] **Step 7: Commit** `feat(workout): one set more or fewer on Lift, one more after the last`

---

### Task 3: The exercise list on the phone

**Files:** create `backend/src/gymtracker/workouts/exercise_list.py`, `backend/tests/test_exercise_list.py`, `frontend/src/features/workout/exerciseList.ts`, `frontend/src/offline/exerciseList.ts` and tests. Modify `workouts/routes.py`, `workouts/prepare.py`, `tests/security/test_cross_user.py`, `offline/today.ts` (`change`, `foldFinished`, `unfold`, `renameFinished`), `offline/asks.ts` (`counted`), `offline/queue.ts` (`dropStoredPain`), `offline/upgrade.ts`, `api/queries.ts`, `workoutStore.ts` (`prefetchPrepared`), `rewards.ts`; run `make gen-api`.

**Interfaces, produces:**

```python
class ExerciseDone(BaseModel):          # only for exercises the caller has finished sets of
    last: LastSession | None            # None only on the phone: first done offline (listWithFolds)
    marks: MarksOut
    held: Held | None                   # progress/held.py, by the active plan

class ListedExercise(BaseModel):
    slug: str; name: str; aliases: list[str]; equipment: str; measure: str; is_unilateral: bool
    primary_muscles: list[str]; secondary_muscles: list[str]; images: list[str]; is_custom: bool
    step_kg: Decimal
    pace: float | None                  # load_corrections
    done: ExerciseDone | None

class ExerciseList(BaseModel):
    exercises: list[ListedExercise]     # by name
    stacks: list[Stack]                 # the last 5, so the phone knows which workouts it counts

async def exercise_list(db: AsyncSession, now: datetime) -> ExerciseList
# GET /api/v1/workouts/exercises
# PreparedWorkout gains: pace: PaceOut  {seconds_per_rep: float, setup_s: int}
```

```ts
// features/workout/exerciseList.ts, pure
export type ListedExercise = components["schemas"]["ListedExercise"];
export function searchExercises(list: ListedExercise[], q: string, muscle: string | null): ListedExercise[];  // at most 50
export function fromPrepared(prepared: PreparedWorkout[]): ListedExercise[];   // planned ones and substitutes, for a phone without the list
// rewards.ts
export function listWithFolds(list: ListedExercise[], folds: Fold[]): ListedExercise[];   // marks, as withFolds; never done before: done = { last: null, marks, held: null }
// offline/exerciseList.ts
export function keepExerciseList(asked: Ask, answer: ExerciseList): Promise<ListedExercise[]>;
export function keptExerciseList(): Promise<ListedExercise[] | null>;
// api/queries.ts, key ["prepare", "exercises"]
export const exerciseListQuery;
```

- [ ] **Step 1: Write the failing backend tests**

```python
async def test_the_list_has_shared_and_own_exercises_in_short_form(...)
async def test_an_exercise_done_has_last_time_bests_step_and_held(...)   # same figures as prepare gives that lift
async def test_an_exercise_never_done_has_no_history(...)                # done is None, step_kg is set
async def test_held_for_pain_goes_when_consent_is_withdrawn(...)
async def test_the_number_of_queries_does_not_grow_with_the_library(...)
async def test_prepare_says_the_pace_settings(...)                       # defaults 3.0 and 60
# tests/security/test_cross_user.py
async def test_the_exercise_list_holds_nothing_of_the_owners(owner, intruder):
    text = (await intruder.get("/api/v1/workouts/exercises")).text
    assert [m for m in owner.markers() if m in text] == []
    # and the squat's marks are the intruder's own, as in the prepare test
```

Add the list to `test_the_owner_sees_the_markers_in_their_own_listings` with `owner.ids["slug"]`.

- [ ] **Step 2: Run** `nice uv run pytest tests/test_exercise_list.py tests/test_prepare.py tests/security`. Expected: the new ones fail.
- [ ] **Step 3: Implement the endpoint** from the parts `prepare.py` uses (`_last_session`, `_marks`, `increment_for`, `recent_stacks`, `held_lifts`), in the caller's own transaction. Share them, do not copy. Run Step 2 again, all pass. Then `make gen-api`.
- [ ] **Step 4: Write the failing phone tests**

```ts
// exerciseList.test.ts
test("finds the start of any word in a name or another name, whatever the case");   // "row", "lat pull", an alias
test("exact names first, then names that start with it, then the rest, each by name");
test("a muscle matches main and other muscles; together with words both must match");
// offline/exerciseList.test.ts
test("kept and read back without signal");
test("a workout finished on this phone counts once: before it is sent, after, and once an answer lists it");
test("an exercise first done offline has its bests in the list, and no last time");
test("signing out clears it");
test("an answer that arrives after signing out, or after consent was withdrawn, is not kept");   // Review Focus 4
test("withdrawing consent drops the kept list and asks again");
test("an older answer does not replace a newer one");
test("changing, activating or deleting a plan asks for the list again");   // "held" goes by the plan
// upgrade.test.ts: "a prepared workout kept without pace gets 3 seconds per rep and 60 seconds of setup"
```

- [ ] **Step 5: Run** `nice pnpm vitest run src/offline src/features/workout/exerciseList.test.ts`. Expected: they fail.
- [ ] **Step 6: Implement.** The record is `exercises` in `meta` (`{ answer, folds }`), so signing out and a change of user already clear it; `dropStoredPain` deletes it. Follow `keepBoard` and `keptBoard` for asks, folds and `isOlder`. The query key starts with "prepare", so whatever refreshes or removes all prepared workouts (a sync, settings, consent) does the same here; `prefetchPrepared` also fetches the list, and a failure there never fails the workouts. A new custom exercise invalidates it, and so do `planChanged` and `deletePlan`, whose keys name one plan and would miss it.
- [ ] **Step 7: Check the size.** With the full seed the answer stays under 100 kB compressed (`gzip -c | wc -c`); write the figure in the handoff.
- [ ] **Step 8: Run the whole frontend suite, backend tests of `tests/`'s files that use prepare and exercises, lint, format and types of both sides.** Expected: all pass.
- [ ] **Step 9: Commit** `feat(workout): the phone keeps a short list of all exercises`

---

### Task 4: Swap and add, the rules

**Files:** create `exerciseSwap.ts`, `predict.ts` and tests. Modify `workoutMachine.ts`, `planOps.ts`, `rewards.ts`, `workoutStore.ts` (`asPerformed`, `restoreSession`, `loadWorkout`), `offline/upgrade.ts`, `WorkoutScreen.tsx` (adapts today's Swap sheet to the new event), `RestField.tsx` (`stepKgOf`, `measureOf`), `FinishSummary.tsx` (`changeText`, `namesBySlug`), `features/plan/ops.ts` (move `TARGET_DEFAULTS` there from `SetRows.tsx`; export `NEW_SETS`, `NEW_REST_S`), `i18n/en.json`. Add `offline/kept/workout-before-swap-any.json` (an old swap in progress).

**Interfaces**
- Consumes: `ListedExercise`, `fromPrepared`, `prepared.pace` (Task 3), `Member.skipped` (Task 1).
- Produces:

```ts
export interface SwapChoice {
  exercise: ListedExercise;
  eachSide: boolean;
  /** Typed in the check; undefined: left as it was offered. */
  kg?: string;
}
| { type: "SWAP"; itemId: string; to: SwapChoice }       // to.exercise.slug === plannedSlug: back to the plan
| { type: "ADD_EXERCISE"; itemId: string; choice: SwapChoice; sets: number }    // itemId from newId()

// WorkoutState gains
exercises: Record<string, ListedExercise>;    // every exercise swapped in or added, by slug
// Member gains
eachSide: boolean | null;                     // chosen at the swap; null: the plan's own exercise
before: PlannedSet[] | null;                  // its sets before the first swap, for swapping back

// workoutMachine.ts: the one place that says what is known of the exercise in place
export interface ExerciseFacts { name: string; equipment: string; measure: string; stepKg: string;
  last: LastSet[]; marks: Marks | null; held: boolean; pace: number | null }
export function factsOf(state: WorkoutState, slug: string): ExerciseFacts;   // prepared item, else state.exercises, else substitute

// exerciseSwap.ts
export function convertSides<T>(sets: T[], sideOf: (s: T) => PlanSide, withSide: (s: T, side: PlanSide) => T, eachSide: boolean): T[];
export function targetFor(measure: string, target: Target): Target;          // kept if of the same kind, else TARGET_DEFAULTS
export function firstEachSide(exercise: ListedExercise): boolean;            // as last done, else is_unilateral
export function firstValues(exercise: ListedExercise, target: Target, index: number, kg?: string): SetValues;
// predict.ts
export function itemSeconds(args: { sets: PlannedSet[]; warmups: number; secondsPerRep: number; setupS: number; pace: number | null }): number;
```

- [ ] **Step 1: Write the failing tests for sides and figures** in `exerciseSwap.test.ts`

```ts
test.each([
  // from, eachSide, to
  [[null, null, null], true, ["each", "each", "each"]],
  [["each", "each", "each", "right"], false, [null, null, null, null]],
  [["right", "right", "right", "right", "left", "left", "left"], false, [null, null, null, null]],
  [["each", "each", "each", "right"], true, ["each", "each", "each", "right"]],
  [[null, null], false, [null, null]],
])("convertSides %j, each side %s", (from, eachSide, to) => { /* expect(sides).toEqual(to) */ });
test("figures come from last time, the last set repeated when there are more sets now");
test("never done: empty weight, and the plan's lowest reps");
test("a weight typed in the check goes to every set; the reps still come from last time");
test("reps to time: last time's seconds, else 30 with the target 30 to 45");
```

- [ ] **Step 2: Write the failing reducer tests**

```ts
test("two-arm to one-arm: right then left, no rest between, one set and one block each");
test("logged sets stay with the old exercise; same number and rest for the others");
test("one side logged: that set counts as done and its other side is dropped", () => {
  expect(currentStep(swapped)).toMatchObject({ slug: "dumbbell_row", number: 2, count: 3 });
});
test("swapping one member of a superset leaves the partner as it is");
test("swapping back restores the sets, sides and figures not started");
test("a second swap keeps the sets logged for the first");
test("the figures of a swapped exercise follow the set logged before, as for a planned one");
test("an added exercise comes last: 3 sets, 8 to 12, rest 90, both sides when asked");
test("the new exercise's own bests decide its plate, records and 'Beat last time'");   // rewards.test.ts
test("swapped before the first set: warm-ups keep their reps, have no sides and an empty weight");   // also with a weight typed
test("swapped for an exercise in time or distance: warm-ups not started are gone");
test("right x4, left x3, three rights logged, swapped to two-arm, then one set more: indexes 0 to 6, each once");
test("the same with an earlier right taken out again: still no index twice");
test("time left counts each side of a swap, an added exercise, and one set more", () => {
  // 3 sets of 8 to 12, 3 s a rep, rest 90, setup 60: 108 + 180 + 60
  expect(timeLeftS(twoArm)).toBe(348);
  expect(timeLeftS(eachSide)).toBe(456);
});
```

- [ ] **Step 3: Write the failing tests for saving, syncing and reopening**

```ts
// planOps.test.ts
test("a swap to one side updates the exercise, and side and weight of every plan set");  // also the sets already logged
test("a swap to time also replaces the targets");
test("right x4, left x3 to two-arm saves four sets, also when all four rights were logged first");
test("sets dropped with their side are deleted, but not listed as removed by the user");
test("a deload week does not offer a swap that changes sides or targets");
test("an added exercise is inserted at the end of the last section; one that was skipped, or has no logged set, is not offered");
test("performedSnapshot: added in the last section, left-out ones stay, sides as done");
// workoutStore.test.ts, Review Focus 3
test("opened on another device: swapped and added exercises have their names, sides and sets");
test("a round done with both arms before a swap to one arm is not asked for again");
test("right x4, left x3 swapped after three rights: no logged set is asked for again");
test("swapped before the first set, opened on another device: the warm-ups have no weight, and are gone for an exercise in time");
test("an added exercise opened on another device goes on from its first set");
test("a workout swapped by the version before opens without the planned lift's weight");
test("an added exercise survives two round trips: equal snapshots, every id at most 64 characters");
test("without the list there, the name comes from the slug and nothing is lost");
// upgrade.test.ts, Review Focus 1
test("an old swap in progress opens with its exercise, and no weight of the planned one", () => {
  expect(currentStep(opened)!.values.kg).toBeNull();
});
test("a new swap with a typed weight is the same after a reload");
```

- [ ] **Step 4: Run** `nice pnpm vitest run src/features/workout src/offline src/features/plan`. Expected: the new ones fail.
- [ ] **Step 5: Implement the reducer.**
  - On the first swap `before` takes the member's sets. A set counts as started when any side is logged; a half-logged one keeps only its logged side. The other working sets go through `convertSides`, `targetFor` and `firstValues`; those kept are then numbered on, so index equals position. Only sets after the last logged one are dropped. Logged sets keep their index. `ADD_SET` numbers its set one above the highest index there.
  - Warm-ups not started keep their reps and no sides, with `values.kg` and `planWeightKg` null ("type the weight", as today). For an exercise not measured in weight and reps they are dropped.
  - `planWeightKg` of a swapped or added set is the typed weight, else null. For these sets the order is: typed weight, last time, the set logged before in this workout, the plan's reps. After a typed weight the set logged before comes first.
  - Swapping back uses `before` for the sets not started (without it, the plan's sets by key).
  - A superset member keeps one set per round whatever the sides.
  - An added block has the last section's id and the set keys `${itemId}:${i}`, which are also their ids in the snapshot, with `prescriptionId` null and `added` true from the start. Their base is `firstValues`, not the set before: `carryMember` must not look for a set before index 0 (today it would throw); "added" is a block whose id is not in the template.
- [ ] **Step 6: Implement time.** `itemSeconds` follows `predict_item` and the correction in `predict_workout` line by line, supersets included; `timeLeftS` uses it for swapped, added or lengthened blocks and the server's figure for the rest, divided by the planned number of steps.
- [ ] **Step 7: Implement plan ops, snapshot and reopening.** The snapshot takes side, target and weight from the sets as they are now. `asPerformed` reads the exercise, sides and added blocks from the snapshot instead of replaying `SWAP`. Sets of an added block get their snapshot id back as key, with `prescriptionId` null and `added` true, so ids never grow (the server allows 64 characters). For a swapped member, a snapshot weight equal to the plan's own for that set is the old version's leftover: take it as null. The warm-up rule of Step 5 applies here too, to warm-ups without a logged set: `buildBlocks` makes them again with the planned lift's weight. `loadWorkout` asks for the exercise list, falls back to the kept one, then to the name from the slug. A logged set whose exercise is no longer the member's counts as done with the sides it has.
- [ ] **Step 8: Old records.** `readWorkout`: `exercises` {}, `eachSide` null, `before` null; for an old swap, `planWeightKg` null on its sets. Old means the kept record has no `exercises` field: this runs on every read, and must not touch a new swap's typed weight.
- [ ] **Step 9: Run Step 4 again, `pnpm lint && pnpm typecheck`, and `uv run pytest tests/test_sync.py tests/test_finish.py tests/test_plan_ops.py`** with one new sync test: a snapshot with an added one-sided exercise is accepted, and its summary counts both sides as one set. Expected: all pass.
- [ ] **Step 10: Commit** `feat(workout): swap to any exercise or add one, one side at a time`

---

### Task 5: The swap screens

**Files:** create `ExercisePicker.tsx`, `ExercisePicker.test.tsx`. Modify `WorkoutScreen.tsx`, `SwapSheet.tsx` (stays for the plan's editor only), `styles/workout.css`, `i18n/en.json`. Pictures: `swap-search-phone`, `swap-search-results-phone`, `swap-check-phone`.

**Interfaces**
- Consumes: `exerciseListQuery`, `searchExercises`, `fromPrepared` (Task 3); `SwapChoice`, `firstEachSide`, `firstValues` (Task 4).
- Produces:

```ts
interface ExercisePickerProps {
  mode: { kind: "swap"; insteadOf: { slug: string; name: string }; sets: PlannedSet[] } | { kind: "add" };
  suggested: SubstituteOut[];              // empty for "add"
  planId: string | null;
  exclude: string[];                       // slugs in today's workout, for "In your plan"
  units: Units;
  onPick: (choice: SwapChoice, sets: number) => void;   // sets: chosen for "add"
  onCancel: () => void;
}
```

It draws the contents and the title bar, so Task 6 can show it inside its own sheet.

- [ ] **Step 1: Write the failing tests**

```ts
test("before typing: Suggested with reasons, then In your plan without today's exercises");
test("typing searches every exercise, own ones too; choosing a muscle does as well");
test("no match says so; the exercise being swapped is never in the list");
test("picking opens the check; Back returns to the list with the words still there");
test("the check starts Each side as last done, else as the library says, and shows last time's weight or 'First time, you choose'");
test("Each side says '3 sets of 12 right, then 12 left'; off, '3 sets of 12'");
test("Swap sends the exercise, Each side, and the weight only if it was changed");
test("Add has the title 'Add', the number of sets from 1 to 10 (starts at 3) and the button 'Add'");
test("without the list: suggested and plan exercises are there, and search says it needs signal once");  // Review Focus 5
test("two taps on Swap swap once");
// WorkoutScreen.test.tsx
test("Cancel goes back to the workout, not to All sets");
test("after a swap Lift shows the new exercise and its first side");
```

- [ ] **Step 2: Run** `nice pnpm vitest run src/features/workout/ExercisePicker.test.tsx src/features/workout/WorkoutScreen.test.tsx`. Expected: they fail.
- [ ] **Step 3: Implement** from the pictures with `Sheet`, `Row`, `Photo`, `Menu`, `Switch`, `Stepper`; muscle names from `features/plan/format.ts`. Exact words: "Instead of {{name}}", "For this workout only. Sets you logged stay.", "Search all exercises", "Suggested", "In your plan", "One side at a time", "Each side", "Weight", "First time, you choose"; without the list: "Searching all exercises works once this phone has been online." "In your plan" reads `allPrepared(planId)`. The weight is typed in the user's unit and stored in kg (`fromDisplay`).
- [ ] **Step 4: Run Step 2 again, `pnpm lint && pnpm typecheck`, and compare with the pictures** on the phone and in the 480 px dialog. Focus goes to the title of each step and back to the row on Back. Expected: all pass.
- [ ] **Step 5: Commit** `feat(workout): swap for any exercise, with a check before it`

---

### Task 6: Adjust today

**Files:** create `adjustToday.ts`, `AdjustSheet.tsx` and tests. Modify `workoutMachine.ts`, `workoutStore.ts` (`startWorkout`), `today/startWorkout.tsx`, `today/TodayScreen.tsx` (also Other day and the choose list), `plan/StartWorkout.tsx`, `today/workoutList.ts` (export `isWarmup`), `AllSets.tsx`, `WorkoutScreen.tsx`, `styles/`, `i18n/en.json`. Pictures: `today-adjust-phone`, `adjust-today-phone`, `adjust-today-desktop`, `adjust-during-phone`.

**Interfaces**
- Consumes: `ExercisePicker` (Task 5), `SwapChoice`, `timeLeftS` (Task 4), `Member.skipped` (Task 1).
- Produces:

```ts
// workoutMachine.ts
export interface Adjustments {
  /** Every member that is off, not only the ones changed. */
  off: string[];
  swaps: Record<string, SwapChoice>;
  added: { itemId: string; choice: SwapChoice; sets: number }[];
}
/** The workout with these changes, without moving on or finishing: for the sheet's rows and times. */
export function withAdjustments(state: WorkoutState, adjustments: Adjustments): WorkoutState;
| { type: "ADJUST_TODAY"; adjustments: Adjustments }        // withAdjustments, then settle once

// adjustToday.ts
export type BodyPart = "legs" | "back" | "chest" | "shoulders" | "arms" | "core";
export function partsOf(primaryMuscles: string[]): BodyPart[];               // the table in the design, §4
export function bodyParts(state: WorkoutState): { part: BodyPart; itemIds: string[] }[];  // in that order, without the warm-up and exercises with every set logged; no empty part
export function togglePart(off: string[], itemIds: string[]): string[];      // all off: on again; else all off

// workoutStore.ts and useStartWorkout
startWorkout(sessionId: string, planId: string, prepared: PreparedWorkout, adjustments?: Adjustments): Promise<WorkoutState>
start.mutate({ workoutId, adjusted?: { prepared: PreparedWorkout; adjustments: Adjustments } })
```

- [ ] **Step 1: Write the failing rule tests**

```ts
// adjustToday.test.ts
test("each main muscle of the design's table goes to its part, and any other to none");
test("an exercise with main muscles in two parts is in both");
test("the warm-up section is in no part");
test("a finished exercise is in no part, so leaving out its part does not mark it skipped");
test("a part is on only when all its exercises are off; tapping it again brings them back");
// workoutMachine.test.ts
test("ADJUST_TODAY with everything of legs off starts at the first exercise left");
test("turning off a started exercise keeps its logged sets");
test("turning an exercise off and another on is one change: the workout does not finish in between");
test("with nothing left to do it finishes, or is empty if no set counts");
test("an exercise added and then turned off again is not there");
// workoutStore.test.ts
test("started with adjustments: they are there after a reload, and the time sent is the new one");
// planOps.test.ts: "leaving out a body part before Start offers nothing"
```

- [ ] **Step 2: Write the failing screen tests**

```ts
// AdjustSheet.test.tsx
test("the line says 'About 36 min, was 58. Your plan stays the same.'");
test("in a superset only the switched exercise goes off");
test("an exercise that is off has no Swap; a finished one has no switch");
test("the warm-up is one row with its own switch, and no row without a warm-up section");
test("with everything off Start is disabled");
test("Cancel after a swap in the sheet changes nothing");
test("Cancel in the swap list goes back to the sheet with its switches as they were");
test("during the workout: Done, 'About 14 min left, was 38. Sets you logged stay.'");
// TodayScreen.test.tsx: Adjust beside Start and beside "Start now"; not with Resume, and not without a workout to start
// WorkoutScreen.test.tsx: All sets has "Adjust today" above "Finish workout now"; Done shows the next exercise
// WorkoutScreen.test.tsx: finished on another device while the sheet is open: the sheet goes, nothing is applied
```

- [ ] **Step 3: Run** `nice pnpm vitest run src/features/workout src/features/today`. Expected: they fail.
- [ ] **Step 4: Implement the rules.** `startWorkout` applies the adjustments before `START` and sets `prepared.prediction.total_s` to the adjusted `timeLeftS`, which `sync.ts` already sends as `predicted_s`. Before Start the sheet takes a copy of the prepared workout Today shows when it opens, works on `createWorkout` of it, and Start uses that same copy, whatever Today loads meanwhile.
- [ ] **Step 5: Implement the sheet and its two ways in** from the pictures. The sheet holds `Adjustments` in its own state until Start or Done. A failed Start leaves it open and says so (`StartFailed`). Body-part buttons are toggle buttons (`aria-pressed`), switches are named after their exercise.
- [ ] **Step 6: Run Step 3 again, `pnpm lint && pnpm typecheck`, and compare with the pictures.** Expected: all pass.
- [ ] **Step 7: Commit** `feat(today): adjust today's workout before and during it`

---

### Task 7: Browser tests and the older specs

**Files:** create `frontend/e2e/adjust.spec.ts`. Modify `e2e/all-screens.spec.ts`, `e2e/workout.spec.ts`, `docs/superpowers/specs/2026-12-10-gymtracker-design.md` (§9.3), `docs/superpowers/specs/2026-12-16-redesign-design.md` (§3, §4.1 to §4.4).

**Interfaces, consumes:** the screens of Tasks 1 to 6; `startFromOtherDay`, `expectLift`, `skipExercises` in `e2e/helpers.ts`.

- [ ] **Step 1: Write the browser tests** with invented plans, on the phone size

```ts
test("leave out legs before Start, train, finish: no question about the plan, and the plan is unchanged");
test("offline: swap a two-arm lift for a one-arm one found by search, log both sides, reload, finish; online again the server has the sets with their sides");
test("one more set after the last, then − Set and Undo");
test("skip one half of a superset, bring it back from All sets");
test("swap, finish, save to the plan: the plan has the new exercise with its sides");
```

- [ ] **Step 2: Add the 14 new pictures and `allsets-end-phone` to `all-screens.spec.ts`**, so each new screen gets the size and accessibility checks of the others.
- [ ] **Step 3: Run only the files concerned:** `nice pnpm e2e adjust.spec.ts workout.spec.ts offline.spec.ts today.spec.ts fix-set.spec.ts devices.spec.ts` and, in `all-screens.spec.ts`, the groups with changed screens (`-g`). Expected: all pass. GitHub runs the rest.
- [ ] **Step 4: Update the two older specs** where the design replaces them: one line each that says what changed and links to the design. No rewriting around it.
- [ ] **Step 5: Commit** `test(e2e): adjust today, sets, skip and swap in the browser`

---

### Task 8: Final review and the pull request

- [ ] **Step 1:** A reviewer on Opus, new to the code, reads `git diff origin/main...adjust-today` against the design, this plan and the Review Focus. A second Opus reviewer checks the fixes.
- [ ] **Step 2:** Merge the newest `origin/main` in, run the browser files of the changed screens once, then `make check` once on the commit to be pushed. Expected: passes, coverage limits included.
- [ ] **Step 3:** Search everything to be pushed (contents, messages, author addresses) with gitleaks and for personal data. Expected: nothing found.
- [ ] **Step 4:** Report to the owner and ask before pushing one pull request. Merging is the owner's.
