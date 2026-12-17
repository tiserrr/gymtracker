# Redesign 2: workout, plates, sounds. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The dark workout screen with plates, blocks, sounds and rewards, and logged sets that can be fixed.

**Architecture:** Plates, personal bests and totals are pure functions, in Python and in TypeScript, run against one file of cases. The server sends each lift's marks with the prepared workout, so the phone rewards without signal. Editing and removing a set are two new events of the existing workout reducer, sent through the existing queue.

**Tech Stack:** The existing stack; Web Audio and the Vibration API in the browser.

**Spec:** `docs/superpowers/specs/2026-12-16-redesign-design.md` §2.5 to §2.8, §4, §5, and `docs/adr/0005-achievement-rules.md`.

## Global Constraints

All of plan 1's Global Constraints hold. Also:

- No more taps than today: start, set done, skip rest and finish each stay one tap. The last set finishes the workout, so one tap fewer.
- An animation or sound never delays or blocks a tap.
- Nothing is stored twice: no table for plates, bests or totals.
- The reducer stays pure: no clock, no storage, no sound inside it.

## Review Focus

1. **Two workouts without signal.** The second one must know the plates won in the first. Test: Task 5.
2. **A set removed during a rest.** It becomes the next set to do, the rest goes on, and after the rest that set is shown. Test: Task 4.
3. **A workout left open overnight, then finished.** The time on Finish is at most 24 hours and the sounds stay silent on waking. Tests: Tasks 4 and 7.
4. **A weight typed by mistake, 800 instead of 80.** The plates appear, then disappear when the set is corrected, also after the workout. Tests: Tasks 1 and 11.
5. **A long exercise name in a superset with a side, on the small phone.** All lines fit, the buttons stay on screen. Test: Task 12.

---

### Task 1: Plates and bests on the server

**Files:** Create `backend/src/gymtracker/progress/plates.py`, `progress/bests.py`, `fixtures/plate-cases.json`, `backend/tests/progress/{__init__,test_plates,test_bests}.py`. Add both modules to the 100% list.

**Interfaces, produces** (pure):

```python
# bests.py
@dataclass(frozen=True)
class SetFact:
    id: str; session: int; slug: str; side: Literal["left", "right"] | None
    kg: Decimal | None; reps: int | None; seconds: int | None; meters: int | None

@dataclass(frozen=True)
class Marks:                      # one lift, after its finished sessions
    start_kg: Decimal | None
    left_kg: Decimal | None; right_kg: Decimal | None
    reps: int | None; seconds: int | None; meters: int | None
    sessions: int
    @property
    def best_kg(self) -> Decimal | None: ...   # the lower side; None unless both have one

def marks(sets: Sequence[SetFact]) -> Marks: ...             # one lift, oldest session first
def personal_bests(sets: Sequence[SetFact]) -> set[str]: ... # ids of the record sets, one lift

# plates.py
Units = Literal["kg", "lb"]
Family = Literal["weight", "workouts", "lifted"]

@dataclass(frozen=True)
class Goal:
    family: Family; next: Decimal; base: Decimal; now: Decimal; fraction: float; to_go: Decimal

def ladder(equipment: str, units: Units) -> Callable[[Decimal], Decimal] | None  # next plate above a value
def won(start: Decimal, best: Decimal, equipment: str, units: Units) -> list[Decimal]
def weight_goal(m: Marks, equipment: str, units: Units) -> Goal | None
def milestones_won(family: Family, value: Decimal) -> list[Decimal]
def milestone_goal(family: Family, value: Decimal) -> Goal
def in_units(kg: Decimal, units: Units) -> Decimal          # as the app shows it
def lifted(volume_kg: Decimal, units: Units) -> Decimal      # tonnes, or tons of 2000 lb
```

```python
@dataclass(frozen=True)
class LoggedFact:                 # in `bests.py`; a SetFact and where it came from; `facts.py` reads these
    fact: SetFact; session_id: UUID; day: date; item_id: str; set_index: int; completed_at: datetime
    section_id: str | None; started_at: datetime; pain: int | None   # for Progress, plan 4
```

`SetFact` lists hold only working sets that were not removed, of finished sessions. Values in `won` and `Goal` are in the user's unit. `fraction` is cut (not rounded) to 4 decimals, in both languages.

**`fixtures/plate-cases.json`**: `{"weight": [...], "milestones": [...], "bests": [...]}`.
- weight case: `{name, equipment, units, sessions: [[{kg, reps, side}]], start, best, won, next, base, fraction}`.
- milestones case: `{name, family, value, won, next, fraction}`.
- bests case: `{name, sessions: [[{id, kg, reps, side, seconds, meters}]], records: [id]}`.

- [ ] **Step 1: Write the cases, then the tests that run them.** One case per row 1 to 11, 13, 15, 16 and 18 of ADR 0005 with its example (row 12 warm-ups and row 14 swaps never reach these functions: `test_warmups_never_count` and `test_swapped_set_counts_for_the_lift_done` in `test_facts.py`, the same two in `rewards.test.ts`), plus:

| Case | Expect |
|---|---|
| barbell, only 62.5 × 5 once | start 62.5, won none, next 70, fraction 0 |
| dumbbell 8 to 10 | won 10, next 15 |
| dumbbell lb, start 22.5, best 25 | won 25, next 35 |
| barbell lb logged 61.235 kg (135 lb), best 72.575 (160 lb) | won 140, 160; next 180 |
| best exactly 79.999 kg | shows 79.999, the 80 is not won |
| no finished session | start None, no goal |
| first session without weight, second 60 | start 60, none won, next 70 |
| lifted 199.999 | fraction 0.9999 |
| best drops later (80, then 70) | best stays 80 |
| workouts 0 | won none, next 1, fraction 0 |
| workouts 100; 149; 150 | next 150; 150; 200 |
| lifted 9.99; 10 | next 10; won 10, next 25 |
| bests: 60, 62.5 twice in session 2 | the first 62.5 only |
| bests: 80 then 82.5 in one session, before 75 | the 82.5 only |
| bests: first session | none |
| bests: one-sided, right 22 in session 2, left 22 in session 3, before 20 and 20 | the left set of session 3 |
| bests: plank 40 s, 35 s, 45 s | the 45 s |
| bests: push-ups 12, 15 without weight | the 15 |
| bests: weight first logged in session 2 on a lift without weight | none for weight in session 2 |

  Property tests with Hypothesis: adding a set in a new last session never removes a plate; `won` is sorted and all above start; `0 <= fraction < 1`; `personal_bests` gives at most one id per session.
- [ ] **Step 2:** Run `uv run pytest tests/progress`. Expected: FAIL.
- [ ] **Step 3:** Implement. Milestone steps: workouts 1, 5, 10, 25, 50, 100, then +50; lifted 10, 25, 50, 100, then +100. A lift counts as weighted for `personal_bests` from the first session with weight on; after that its sets without weight set no best. Bests from before stay. Shared case: 12 reps, then 15 reps, then 5 kg × 10 gives one record, the 15.
- [ ] **Step 4:** Run. Expected: PASS, 100%.
- [ ] **Step 5:** Commit `feat(progress): achievement plates and personal bests as pure rules`.

---

### Task 2: The same rules on the phone

**Files:** Create `frontend/src/lib/{plates,bests}.ts` (+ tests). Add both to the 100% list.

**Interfaces, produces:**

```ts
interface Marks { start_kg: string | null; left_kg: string | null; right_kg: string | null;
                  reps: number | null; seconds: number | null; meters: number | null; sessions: number }
interface SetFact { id: string; side: "left" | "right" | null; kg: string | null; reps: number | null;
                    seconds: number | null; meters: number | null }
interface Goal { family: "weight" | "workouts" | "lifted"; next: number; base: number; now: number; fraction: number; toGo: number }
addSession(marks: Marks | null, sets: SetFact[]): Marks     // after one more finished session
withLive(marks: Marks | null, sets: SetFact[]): Marks       // bests with today's sets, start unchanged
recordIds(marks: Marks | null, sets: SetFact[]): Set<string>  // of this session
weightGoal(m: Marks, equipment: string, units: Units): Goal | null
weightPlatesBetween(before: Marks, after: Marks, equipment: string, units: Units): number[]
milestoneGoal(family, value: number): Goal
milestonesBetween(family, before: number, after: number): number[]
```

- [ ] **Step 1: Failing tests** read `../../../fixtures/plate-cases.json` and run every case: `addSession` folded over the sessions gives start, best, won, next, base and fraction; `recordIds` gives the records session by session.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. Compare in thousandths of a kilo or tenths of a pound as integers, never as floats.
- [ ] **Step 4:** Run. Expected: PASS, 100%. **Step 5:** Commit `feat(web): the same plate rules on the phone`.

---

### Task 3: The prepared workout carries the marks

**Files:** Create `backend/src/gymtracker/progress/facts.py`. Modify `workouts/prepare.py`, `workouts/finish.py`. Test `test_prepare.py`, `test_finish.py`, `backend/tests/progress/test_facts.py`.

**Interfaces, produces:**

```python
# facts.py: the one place that reads working sets for plates, blocks and totals
async def load_facts(db: AsyncSession, zone: ZoneInfo, slugs: Collection[str] | None = None) -> list[LoggedFact]
    # oldest session first, then in the order done
def by_lift(facts: Sequence[LoggedFact]) -> dict[str, list[SetFact]]
class Stack(BaseModel):
    session_id: UUID; date: date; workout_name: str
    blocks: list[bool]            # one per working set in the order done; True: personal best
async def recent_stacks(db: AsyncSession, zone: ZoneInfo, limit: int) -> list[Stack]   # oldest first
class Totals(BaseModel):
    workouts: int; sets: int; volume_kg: Decimal

# prepare.py
PreparedItem += marks: MarksOut | None; substitute_marks: dict[str, MarksOut]
PreparedWorkout += totals: Totals; stacks: list[Stack]        # the last 5

# finish.py: SessionSummary +=
plates: list[PlateOut]       # won in this session, highest first
                             # PlateOut(family, value: Decimal, slug: str | None, name: str | None)
record_set_ids: list[UUID]; sets: int; volume_kg: Decimal; totals: Totals; stacks: list[Stack]  # the last 6
items[].best: SetFigures | None; items[].last_best: SetFigures | None  # SetFigures(kg, reps, seconds, meters)
items[].last_sets: list[LastSetOut]   # the session before, for "Last time" per set
```

A set done on both sides (same session, item and `set_index`) is one block and one set in every count; it is brass if either half is a record. The plates of a session are those after it minus those before it, in session order. `finish_session` no longer builds a summary (its result was never used); it returns None and only the summary route reads the history.

- [ ] **Step 1: Failing tests:** `test_marks_after_three_sessions` (60, 70, 65: start 60, best 70); `test_marks_for_a_substitute`; `test_marks_none_for_a_new_lift`; `test_totals_count_finished_only`; `test_one_sided_set_is_one_block`; `test_stacks_oldest_first_with_records`; `test_summary_plates_won` (best 75, then 80: one plate 80); `test_summary_first_workout_wins_the_first_plate`; `test_summary_after_a_correction` (80 synced again as 70: no plate); `test_summary_of_an_old_session_uses_its_own_past` (a later heavier session does not change it); `test_prepare_query_count_does_not_grow_with_exercises`; `test_finishing_does_not_read_the_history` (query count of a sync of 1 and of 30 finished workouts, per workout the same); `test_best_and_last_best_by_estimated_max` (80 × 6 beats 75 × 7; a plank by seconds). Cross-user: B's prepare and summary hold nothing of A (existing inventory).
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement, one query for all slugs. **Step 4:** `make gen-api`, run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(workouts): marks, totals and stacks for the phone`.

---

### Task 4: Fix, remove, bring back; the last set finishes

**Files:** Modify `offline/upgrade.ts`, `features/workout/workoutMachine.ts`, `workoutStore.ts`, `offline/{queue,sync}.ts`, `planOps.ts` if needed. Tests beside them, and `backend/tests/test_sync.py`.

**Interfaces, produces:**
- `LoggedSet.removed: boolean` (missing in stored data reads as false). `liveSets(state): LoggedSet[]`, oldest first; everything that counts sets uses it.
- Events: `SET_EDIT { setId, values: Partial<SetValues> }`, `SET_REMOVE { setId }`, `SET_RESTORE { setId }`, `UNSKIP_ITEM { itemId }`, `RESUME_EMPTY`.
- `SET_EDIT`, `SET_REMOVE` and `SET_RESTORE` are also allowed when finished.
- Any event that empties the cursor (last set logged, last open exercise skipped, last open set removed) gives `status: "finished"`, `phase: "done"`, `endedAt: now`, if at least one set is logged and not removed. With none it gives `phase: "empty"`, status `active`; `UNSKIP_ITEM` leads out of it; `ADD_SET` is not offered there. Loading a stored state that is `done` but `active` (the old version allowed it) applies the same rule, with `endedAt` the last set's time. `ADD_SET` and `UNSKIP_ITEM` on a finished workout reopen it (`status: "active"`, `endedAt: null`, `phase: "lift"`). `FINISH` stays for ending early; remaining blocks become `unlogged`. `FINISH` with no logged set gives `empty` too and marks nothing `unlogged`, and the new event `RESUME_EMPTY` goes back to the first open exercise (`lift`) when nothing was skipped. Test both.
- `toSetUpsert` sends `deleted: set.removed`.
- `offline/upgrade.ts`: `readPrepared(kept: unknown): PreparedWorkout` and `readWorkout(kept: unknown): StoredWorkout` fill what an older version did not keep (`marks: null`, `substitute_marks: {}`, `totals: null`, no stacks, `removed: false`, `restSetId: null`). Every read of those stores goes through them. **`totals: null` means "not known", not zero** (the type on the phone is `Totals | null`): while it is null there is no goal, plate or record, Lift shows the `work` plate, Finish leaves out "727 sets so far.", and `foldIntoCache` leaves marks and totals alone. The server's summary brings what was won. Test: an old record, finished offline, shows no plate; after the sync it shows the server's. No stored session or set is ever dropped by an update.
- `SET_REMOVE` while active frees its step, so the cursor goes back to it; a running rest goes on. New state field `restSetId`: the set a rest belongs to. When the rest ends, `restTakenS` is written to that set only, and to nothing if it was removed. When finished, removing only removes. `SET_RESTORE` of a step logged again in the meantime does nothing.
- Finish time shown: `min(endedAt - startedAt, 24 h)`.

- [ ] **Step 1: Failing reducer tests**, one per line above, and: editing keeps pain, note and times and raises `updatedAt`; editing an unknown set returns the same state; removing the last logged set sets `lastSetId` to the one before; removing during a rest keeps `restEndsAt` and leaves the earlier set's `restTakenS` alone (Review Focus 2); skipping the last exercise finishes; skipping all with nothing logged gives `empty`, bringing one back gives `lift`; an old state `done` and `active` loads as finished; a superset with one half removed goes back to that member; a one-sided set with one side removed asks for that side; a finished workout with every set removed stays finished; a prepared workout, an unfinished workout and sets saved by the version before this plan (kept as JSON fixtures) load, go on and finish.
- [ ] **Step 2: Failing queue and server tests:** a removed set is sent once with `deleted: true`; restore before sending sends it alive; an edit made while a send is running is sent again; the server keeps the newer of two edits from two devices and answers the same for a repeated one; a set removed on the server by another device stays removed when an older edit arrives; a session going finished, active, finished teaches the pace once.
- [ ] **Step 3:** Run. Expected: FAIL. **Step 4:** Implement. **Step 5:** Run. Expected: PASS.
- [ ] **Step 6:** Commit `feat(workout): fix or remove a logged set`.

---

### Task 5: What a set earned

**Files:** Create `features/workout/rewards.ts` (+ test), modify `workoutStore.ts`, `offline/db.ts`. 100% list: `rewards.ts`.

**Interfaces, produces:**

```ts
interface Plate { family: Goal["family"]; value: number; slug: string | null; name: string | null }
interface Reward { plates: Plate[]; goal: Goal | null; goalBefore: Goal | null; blocks: boolean[]; records: string[] }
sinceLastRest(state: WorkoutState, units: Units): Reward  // the sets of the round just done
sessionReward(state: WorkoutState, units: Units): Reward  // the whole workout, plates highest first
liftPlate(state: WorkoutState, step: StepView, units: Units): PlateView
// PlateView = { kind: "next", goal } | { kind: "plain" } | { kind: "work", done: number, total: number }
beatsLast(step: StepView): boolean                        // spec §5.5, same set number
finishedStacks(state): Stack[]                            // the prepared stacks plus this workout
foldIntoCache(state: WorkoutState): Promise<void>         // this workout into every kept prepared workout
```

Plate kind by spec §4.1: `work` for warm-ups, for lifts without a ladder or start; `plain` for `hold_pain` and `deload`; else `next`. "Highest" orders weight plates by fraction of the lift's start, then workouts, then lifted.

`foldIntoCache` runs when a workout finishes and again when it is fixed: it replaces the marks, totals and stacks in the `prepared` store by those with this workout counted once (kept by session id). A fresh prepared workout from the server replaces it all, and then every finished workout still unsent on this phone is folded in again, so an answer that overtakes the sync loses nothing. `preparedWorkout()` folds both what it stores and what it returns, so an answer still fresh in memory cannot undo it.

After a sync that accepted a finished, fixed or deleted workout, the queries `today`, `prepare` and all of Progress are made stale (`onSynced` in `offline/sync.ts`; plans 3 and 4 add theirs to the one list `TRAINING_KEYS`).

- [ ] **Step 1: Failing tests:** one set wins two plates; a superset gives nothing at the click and both blocks at the round's rest; a one-sided set gives one block after the second side; a held lift gives blocks but no goal; a removed set takes its plate away; the last set of the first workout ever gives the 1-workout plate; `beatsLast` for 75 × 8 over 75 × 7, 80 × 6 over 75 × 7 (by estimated max), 72.5 × 8 not over 75 × 7, 40 s over 35 s, and nothing to compare; after two offline workouts the second starts from the first's marks (Review Focus 1); folding twice counts once; a prepare answer that arrives before the finished workout was sent still has its plates after folding.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement. **Step 4:** Run, PASS, 100%. **Step 5:** Commit `feat(workout): work out what a set earned`.

---

### Task 6: Plate, blocks and photo

**Files:** Create `components/{Plate,Wall,Photo}.tsx` (+ tests), `components/photoCrops.ts`, `styles/materials.css`. Copy `plate-264.png`, `plate-880.png`, `b-rub.png`, `b-lit.png`, `b-bra.png` from `docs/design/redesign/source/tex/` to `src/assets/`. Delete `PlainPlate.tsx`.

**Interfaces, produces:**

```ts
Plate: { size: number; state: "next" | "won" | "far" | "plain" | "work"; value?: string; name?: string; top?: string;
         fraction?: number; from?: number; label: string; live?: boolean }   // from: animate the ring from here
Wall: { stacks: Stack[]; block: number; perRow: number; tone?: "light" | "dark"; landing?: number;
        dim?: (stack: Stack) => boolean; onOpen?: (sessionId: string) => void }
Photo: { slug: string | null; name: string; src: string | null; size: number }
initials(name: string): string   // "Romanian deadlift" RD, "Plank" P, "Жим лежачи" ЖЛ
shortLabel(name: string): string // spec §2.6
```

- [ ] **Step 1: Failing tests:** ring dash length for fractions 0 (no ring drawn), 0.5, 0.99 (drawn as 0.97), won (full); `img` role with the given label; under 110 px only the value, over 18 characters the name below; the 264 picture up to 132 px, the 880 above; reduced motion renders the final ring at once; a stack is a list item with "Day B, 9 December, 24 sets, 3 personal bests", a button only with `onOpen`; `landing` marks the last n blocks; `Photo` shows initials without a source and after an `error` event, is `alt=""` beside its name; `shortLabel` for "Day B", "Day A: squat and push", "Upper body", "Ноги".
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to spec §2.5 to §2.8. Drawing values: `docs/design/redesign/source/ui.js`. `?url` imports so the files are precached.
- [ ] **Step 4:** Run, PASS. **Step 5:** Commit `feat(web): plates, blocks and photos`.

---

### Task 7: Sounds

**Files:** Create `lib/sound/{recipes,player,settings}.ts`, `features/settings/SoundsScreen.tsx` (+ tests), route `/settings/sounds`. Modify `useRestTimer.ts`, `SettingsScreen.tsx`. Delete `features/workout/restSound.ts` and its test.

**Interfaces, produces:**

```ts
type Moment = "set" | "tick" | "go" | "win"; type Style = "metal" | "bells" | "beeps";
interface SoundSettings { style: Style; volume: number; on: Record<Moment, boolean>; muted: boolean; vibrate: boolean }
readSounds(): SoundSettings; saveSounds(s: SoundSettings): void   // localStorage "gt.sounds"; broken data: defaults
play(moment: Moment, force?: boolean): void; unlock(): void; canVibrate(): boolean
useRestTimer(restEndsAt: number | null, onElapsed: () => void): number   // plays ticks and the end itself
```

Defaults: metal, 0.7, all on, not muted, vibration on where the device has it. An old `gt.rest-sound-off` is read once as `muted`.

**Recipes** (the owner chose these by ear; keep every number). `tone(at, Hz, length s, gain, type = sine)`: gain rises in 3 ms, then falls exponentially to 0.0001. `noise(at, length, gain, Hz)`: band-passed white noise shaped by (1 − x)³. `metal(at, f, d, g)`: tones at f × 1, 2.76, 5.4, 8.93 with length d ÷ (1 + 0.6i) and gain g ÷ (1 + 1.3i). `bell(at, f, d, g)`: tone f, and 2f with 0.6 d and 0.3 g. All gains × volume.

| | set | tick | go | win |
|---|---|---|---|---|
| metal | noise(0, .06, .9, 1800) + metal(0, 310, .16, .2) | noise(0, .03, .5, 3200) + tone(0, 900, .05, .1) | noise(0, .04, .5, 2600) + metal(0, 620, .7, .24) | metal(0, 440, 1.5, .22), (.14, 587, 1.6, .2), (.28, 880, 1.9, .18) |
| bells | bell(0, 523, .35, .2) | bell(0, 784, .12, .12) | bell(0, 659, .7, .2), (.13, 880, .8, .18) | bell at 0, .12, .24, .36 of 523, 659, 784, 1047, each 1.1, .18 |
| beeps, triangle | tone(0, 660, .09, .18) | tone(0, 880, .06, .14) | tone(0, 1175, .28, .22) | tone at 0, .11, .22 of 880, 1109, 1319, each .18, .2 |

Vibration: set 15 ms, go 60-40-60, win 40-40-40-40-120, tick none.

- [ ] **Step 1: Failing tests** with a fake AudioContext and fake timers: each cell of the table schedules those tones (snapshot of calls); volume scales gains, 0 plays nothing; a switched-off moment and `muted` are silent, `force` plays anyway; ticks once each at 3, 2, 1, then go once; +30 sec inside the last 3 s plays the ticks again later, not twice now; skip rest plays nothing; waking 0.5 s late for a tick is silent, 2.5 s late for the end is silent and still ends the rest (Review Focus 3); a rest of 2 s plays ticks at 2 and 1; no AudioContext, or `resume` refused, throws nothing. SoundsScreen: style, volume, four switches with a play button each, vibration row with "iPhone does not allow this for web apps" where there is none; kept after a reload.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement. Unlock on the first tap of the workout. **Step 4:** Run, PASS. **Step 5:** Commit `feat(web): sounds for the workout`.

---

### Task 8: Lift

**Files:** Rewrite `features/workout/{WorkoutScreen,LiftField}.tsx`; move the route out of `AppShell` in `router.tsx`, full screen, class `dark`; create `styles/workout.css`; remove old rules. Tests beside them.

**Consumes:** `liftPlate`, `beatsLast`, `Plate`, `Stepper`, `play`, `setThemeColor`.

- [ ] **Step 1: Failing tests:** no navigation around the workout; always present: "Leave workout" (back to Today, the workout stays open), "42 min left", name, "Set 2 of 3", plate, figures, last time, All sets, Set done; one line each only when it applies: side, "Warm-up 1 of 2", "Superset, then lateral raise", "Same weight as last time: you noted pain then.", "Deload week: same weight, fewer sets." (both texts exist), "Not synced yet", "This beats it"; the plate label says "NEXT PLATE"; a timed lift shows seconds and the `work` plate; Enter, up, down and Shift with up, down work, not while a field has focus; Set done plays `set` and a second tap within the same render logs once; opening sets the theme colour dark, leaving sets it back; a failed save shows its message and keeps the figures.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to spec §4.1 and the pictures `lift-*`. **Step 4:** Run, PASS. **Step 5:** Commit `feat(workout): the new lift screen`.

---

### Task 9: Rest

**Files:** Rewrite `RestField.tsx`; delete `NextUp.tsx`; create `RewardStage.tsx`, `PainSheet.tsx` (+ tests).

- [ ] **Step 1: Failing tests:** leave button and minutes left, clock, time bar, "Then 75 kg × 8", "Set 8 of 24", the set just logged with Edit, +30 sec, Skip rest, sound switch; pain only with consent, 0 to 10, can be cleared; the reward appears once per rest and not again after a reload or an edit; a won plate shows "80 kg is yours" and plays `win`, a normal set shows "5 kg to your 80 kg plate"; Skip rest works while the reward plays; the clock is announced to screen readers at the start and at 10 s, not each second; after a wake past the end the next lift shows.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to spec §4.2 and `rest-*`. Remember the rewarded set id in the stored state. **Step 4:** Run, PASS. **Step 5:** Commit `feat(workout): the new rest screen with rewards`.

---

### Task 10: All sets and swap

**Files:** Replace `SetsSheet.tsx` by `AllSets.tsx`; create `SetEditor.tsx` (plan 4 uses it too); modify `SwapSheet.tsx`. Tests.

**Produces:** `SetEditor({ set: SetFigures & { measure: string }, units, stepKg, onSave(values): void, onRemove(): void })`.

- [ ] **Step 1: Failing tests:** every exercise and set with last time, the current one marked, done ones ticked; a logged set opens in place; Save edits, Remove shows the toast, Undo restores; a set not logged yet does not open; for a timed set seconds, for distance metres, for each side its own row; notes; swap, skip, bring back, do later, add a set, remove the last set (off when logged), each once; the changes act on the exercise named above them, after finishing the last one; right and left share a number; "Finish workout now" asks first when sets are open; as a right panel at 1440.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to spec §4.3 and `allsets-*`, `swap-phone`. **Step 4:** Run, PASS. **Step 5:** Commit `feat(workout): all sets in one place`.

---

### Task 11: Finish

**Files:** Rewrite `FinishSummary.tsx` (+ test); modify `workoutStore.ts`.

- [ ] **Step 1: Failing tests:** from the phone alone (no network): time, sets, weight; highest plate large, others small; the last six stacks, the new one landing; "Beat last time" lists only lifts better than last time, last and today; no plate: the last four stacks lead, "17 blocks added", "727 sets so far."; nothing logged (`empty`): "Nothing logged yet", "Bring back an exercise" ("Go on" when nothing was skipped), "Delete this workout"; nothing beaten: the section is left out; the first workout ever: "1 workout" plate, no comparison; when the server's summary arrives and differs (compared as numbers, "80" and 80 are equal) it replaces the phone's without a second animation or sound; "Fix a set" opens All sets, and correcting 800 to 80 takes the plates away (Review Focus 4); pain in the last set with consent; plan changes asked only when there are some; a 409 shows the existing message; Done goes to Today.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to spec §4.4 and `finish-*`. **Step 4:** Run, PASS. **Step 5:** Commit `feat(workout): the new finish screen`.

---

### Task 12: In the browser

**Files:** Modify `frontend/e2e/{workout,offline}.spec.ts`; create `e2e/sounds.spec.ts`, `e2e/fix-set.spec.ts`. Replace `docs/images/lift-screen.png`, adjust its text in `README.md`. Update `docs/architecture.md`.

- [ ] **Step 1: Write:** a whole workout at 390 and at 1440 with warm-ups, a superset, a one-sided and a timed exercise, counting taps: one per set plus one per skipped rest; offline: start, win a plate, fix a set, finish, go online, the server's summary shows the same plate; fix a set during the workout and on Finish, then read it back from the API; remove, undo; 375 × 667 with "Single-leg Romanian deadlift with dumbbells", a side and a superset line: Set done inside the viewport, no overlap of any two text boxes (Review Focus 5); reduced motion: no running animation (`document.getAnimations()` empty); sounds: choices kept after a reload. Axe on Lift, Rest, All sets, Finish, Sounds at both sizes.
- [ ] **Step 2:** Run `make check`, `make e2e`. Expected: PASS.
- [ ] **Step 3:** Compare each screen below with its picture, as in plan 1 Task 9 Step 5.
- [ ] **Step 4:** Privacy audit, commit, ask the owner before the pull request. In its text list what only a real iPhone shows: status bar colour, the silent switch, music playing, waking during a rest.

## Every rule and screen has a test

| Rule or screen | Test |
|---|---|
| ADR 0005 rows 1 to 11, 13, 15, 16, 18 | `plate-cases.json` in `test_plates.py` and `plates.test.ts` |
| Rows 12 and 14 | `test_facts.py`, `rewards.test.ts` |
| Data kept by the version before | `upgrade.test.ts` with fixtures |
| Nothing left to do finishes; nothing logged does not | Task 4, `FinishSummary.test` |
| Leave button, minutes left | `LiftField.test`, `RestField.test` |
| An answer that overtakes the sync | `rewards.test.ts` |
| Row 17, correction | `test_summary_after_a_correction`, `rewards.test.ts`, `FinishSummary.test` |
| Row 19, day won | plan 4, `test_won_days` |
| Row 20, all history counts | `test_marks_after_three_sessions`, property tests |
| Personal best | `bests` cases |
| Better than last time | `rewards.test.ts`, `test_best_and_last_best_by_estimated_max` |
| Held lifts quiet | `rewards.test.ts` |
| One set per pair of sides | `test_one_sided_set_is_one_block` |
| Reward timing for supersets and sides | `rewards.test.ts` |
| Works offline, server wins after | `offline.spec`, `FinishSummary.test` |
| Edit, remove, undo, conflicts | Task 4, `fix-set.spec` |
| Last set finishes, adding reopens | Task 4 |
| Sounds: moments, styles, volume, mute, switches, waking, kept | Task 7, `sounds.spec` |
| No more taps | `workout.spec` |
| Photos, initials | `Photo.test` |
| Reduced motion | `Plate.test`, `workout.spec` |
| `lift-phone`, `lift-timed-phone`, `lift-superset-phone`, `lift-held-phone`, `lift-desktop` | `LiftField.test`, `workout.spec` |
| `lift-small-phone` | `workout.spec` at 375 × 667 |
| `rest-phone`, `rest-won-phone`, `rest-pain-phone`, `rest-desktop` | `RestField.test`, `PainSheet.test`, `workout.spec` |
| `allsets-phone`, `allsets-desktop`, `allsets-end-phone`, `swap-phone` | `AllSets.test`, `SwapSheet.test`, `fix-set.spec` |
| `finish-phone`, `finish-no-plate-phone`, `finish-end-phone`, `finish-desktop` | `FinishSummary.test`, `workout.spec` |
| `sounds-phone`, `sounds-desktop` | `SoundsScreen.test`, `sounds.spec` |
