# Redesign 3: Today, plans, new account. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The full Today screen with plate, nearly yours, last workouts and plates won, the plan screens in the new look, and a first day that invites.

**Architecture:** One new route gives Today's figures from the same rules as the workout. Today keeps its last answer and the plan's prepared workouts on the phone, so it opens on any later day without signal. The plan screens change their look and order, not their logic.

**Tech Stack:** The existing stack.

**Spec:** `docs/superpowers/specs/2026-12-16-redesign-design.md` §3, §5.3, §7, §8.

## Global Constraints

All of plan 1's Global Constraints hold. Also: Today is complete after at most three requests (today, prepare, board) and shows the workout before the figures arrive; the plan's other workouts are prepared afterwards.

## Review Focus

1. **Today's workout is empty or has only mobility work.** No weight plate; the next workouts plate shows, and an empty workout says what to do. Test: Tasks 1 and 3.
2. **An exercise of the plan was deleted from the library.** Its row keeps a readable name and initials. Test: Task 3.
3. **Offline on a later day.** The kept answer of yesterday must not say "today" for yesterday's workout. Test: Task 2.
4. **The same lift twice in one workout.** One row each, one plate, no lift twice in Nearly yours. Test: Task 1.
5. **Plan changed on the desktop while the phone is open.** Coming back to the app shows the new workout. Test: Task 6.

---

### Task 1: Today's figures

**Files:** Create `backend/src/gymtracker/progress/{today_board,goals}.py`. Modify `progress/routes.py`. Test `backend/tests/progress/test_today_board.py`. 100% list: `goals.py`, which holds `choose_goals`.

**Interfaces, consumes:** `load_facts`, `marks`, `weight_goal`, `milestone_goal`, `recent_stacks`, `prepare_workout`. **Produces:**

```python
class LiftGoal(BaseModel):
    slug: str | None; name: str | None; family: Family
    next: Decimal; now: Decimal; to_go: Decimal; fraction: float
class WonPlate(BaseModel):
    family: Family; value: Decimal; slug: str | None; name: str | None; won_on: date
class Board(BaseModel):
    goal: LiftGoal; nearly: list[LiftGoal]; stacks: list[Stack]  # the last 6
    plates: list[WonPlate]      # newest first, at most 24
    plates_total: int
def choose_goals(lifts: Sequence[LiftGoal], today: Collection[str], held: Collection[str],
                 workouts: int) -> tuple[LiftGoal, list[LiftGoal]]: ...
def won_days(facts: Sequence[LoggedFact], equipment: str, units: Units) -> list[tuple[Decimal, date]]
def milestone_days(sessions: Sequence[tuple[date, Decimal]], family: Literal["workouts", "lifted"], units: Units) -> list[tuple[Decimal, date]]
    # (day, kg lifted) of every finished session with a working set, oldest first, as totals_of
    # counts them (Ruling T1a, spec §1: one count of workouts done on every screen)
GET /api/v1/progress/board?plan_id&workout_id -> Board     # both or neither
```

Rules, spec §3: the goal is today's lift with the highest fraction, not held; ties by the order in the workout; none: the next workouts plate. Nearly: up to three others with fraction at least 0.5, not held, highest first, each lift once. Held is known only for lifts of the given workout (`hold_pain`, `deload`); in a lighter week every lift counts as held. `won_days` and `milestone_days` go to `plates.py`. Plates won on the same day: weights first, heaviest first, then workouts, then lifted.

- [ ] **Step 1: Failing tests:** `test_goal_is_todays_closest`, `test_held_lift_gives_no_goal`, `test_no_goal_left_shows_workouts`, `test_nearly_leaves_out_the_goal_and_low_fractions`, `test_same_lift_twice_once`, `test_lighter_week_is_quiet`, `test_won_days` (80 reached on 2 and 9 December: 2 December; the second side on the 9th: the 9th), `test_milestone_days` (the fifth session's day wins 5 workouts; a mobility-only session counts; 10 tonnes on the day the sum passes it), `test_same_day_order`, `test_new_account` (goal 1 workout, fraction 0, all lists empty), `test_only_mobility`, `test_pounds`; routes: one id alone is 422, unknown or another user's plan is 404 `plan_not_found` (written out as a cross-user test: the inventory covers only ids in the path), signed out 401, query count the same for 3 and 30 lifts.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement. **Step 4:** `make gen-api`, run, PASS. **Step 5:** Commit `feat(progress): the figures on Today`.

---

### Task 2: Today without signal, on any day

**Files:** Modify `api/queries.ts` (`todayQuery`, new `boardQuery`), `features/workout/workoutStore.ts`, `offline/db.ts`. Create `features/today/offlineToday.ts` (+ test).

**Produces:** `offlineToday(kept: { date: string; today: Today }, date: string): Today`. Same date: the kept answer. Another date: `workouts` empty, `week` with states `open`, `next` null. The board is kept the same way and shown on any date, after `foldIntoBoard(board: Board, unsent: WorkoutState[], prepared: PreparedWorkout[]): Board` (in `offlineToday.ts`): every finished workout not yet on the server adds its stack and its plates, and the goal and nearly yours are worked out again from the kept prepared workouts with `weightGoal`, by the rules of Task 1; a nearly entry for a lift that is in none of them stays as the server sent it. So Today and Lift never show a different "to go". If totals are not known (plan 2 Task 4) the board stays as it was. Every workout of the active plan is prepared ahead, as already happens; new is that they can be chosen on a later day.

- [ ] **Step 1: Failing tests:** same day kept; next day offers no workout as today's but lists all under "Choose a workout" (Review Focus 3); a workout finished offline shows as done on the same day; the 80 won offline: Today aims at the 90, with the plate and the stack added, and says the same "to go" as Lift; the same after the sync, counted once; nothing kept: the error screen; every workout of the plan is in the `prepared` store after Today loads; workouts no longer in the plan are dropped from it; signing in as someone else clears all.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement. **Step 4:** Run, PASS. **Step 5:** Commit `fix(today): start a workout offline after midnight`.

---

### Added while building: workouts that are saved, sent and deleted safely

Not foreseen by this plan. Found in review after Task 2, and done before Task 3, because Today shows what these keep.

- [x] **L1:** The phone lets go of a workout only once the server has every set of it.
- [x] **L2:** A change the phone could not store is held, shown as not saved, and tried again (`offline/unsaved.ts`).
- [x] **L3:** A deleted workout stays deleted, with or without signal (`offline/marks.ts`).
- [x] **L4:** Everything kept on the phone belongs to who is signed in, and reaches nobody else (`offline/owner.ts`).
- [x] **2b:** A finished workout stays finished until a person reopens it; one function says what state a workout is in ([ADR 0007](../../adr/0007-finished-stays-finished.md)).
- [x] **2c:** The same code read as a whole and made plainer, with no change in behaviour, and [one page](../../how-workouts-are-saved.md) on how a workout is saved, sent and deleted.

### Task 3: Today

**Files:** Rewrite `features/today/TodayScreen.tsx`; create `features/today/{WorkoutRows,GoalPlate,NearlyYours,LastWorkouts,PlatesWon}.tsx`, `styles/today.css`. Tests.

**Consumes:** `Plate`, `Wall`, `Photo`, `weekLine`, `OtherDaySheet`, `boardQuery`, `prepareQuery`.

- [ ] **Step 1: Failing tests:** order of content on the phone and in each desktop column as in spec §3; "To beat it" for a workout ahead of its day; the Today figure is the best suggested set (75 × 8 of 65, 70, 75); a row: photo, name, "Last time 75 × 7", "75 × 8"; superset text; a warm-up section as one row "6 quick moves, 8 min"; subtitle from the first line of the notes, else three exercises; a deleted exercise has its slug made readable and initials (Review Focus 2); an empty workout: "Nothing in this workout yet" and "Open the plan"; waiting, nothing planned, resume, offline line; rotation plans; plates label and "See all" to `/progress?view=plates`; no section for an empty list; lighter week line; figures still loading: the workout and Start are there; figures failed: one sentence and "Try again", Start still works; Start is inside the first 844 px.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to the pictures `today-*`. Desktop columns 600 and 460 px. **Step 4:** Run, PASS. **Step 5:** Commit `feat(today): plates, blocks and the week`.

---

### Task 4: The first day

**Files:** Create `features/today/FirstDay.tsx` (+ test). Modify `TodayScreen.tsx`.

- [ ] **Step 1: Failing tests:** no plan, no history: "Your first plate is waiting", the 1-workout plate with an empty ring, "Use the sample plan" (main), "Build my own"; the sample button makes the plan active and shows its workout; twice quickly makes one plan; a failure shows its message and the button works again; no plan but history: "Choose a plan to follow" and the next workouts plate; plan but no history: the normal Today.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to `new-account-*`. **Step 4:** Run, PASS. **Step 5:** Commit `feat(today): an inviting first day`.

---

### Task 5: Plans

**Files:** Modify `features/plan/{PlanList,PlanScreen,PlanWorkspace,WeekColumns,LibraryPanel,Inspector,ItemEditor,SetRows,MuscleFooter,PlanSettings,HistoryScreen,UndoConflict,UndoToast,fields}.tsx`; create `styles/plan.css`. Route `/plan` opens the active plan's week; `/plans` lists all. Tests.

**Produces:** `PlanOut += followed_since: datetime | None; workouts_done: int` (`backend/src/gymtracker/plans/routes.py`, finished sessions of the plan, one query for the list; test in `test_plans_api.py` with another user's and unfinished sessions left out). `planWeek(followedSince: string | null, today: string, zone: string): number | null` in `features/plan/planWeek.ts` takes the date of `followed_since` in the user's zone; null leaves "Week N" out; test Sunday 23:30 local, which is Monday in UTC or the other way round: started Wednesday 30 September 2026, on 16 December: 12; on the start day: 1.

Logic, ops and shortcuts stay: each change saves at once, with Undo. `WeekColumns` and `ItemEditor` read `prepareQuery` for each workout of the open plan, followed or not: the row's weight is the best of `suggestion`; "You're at 75 kg. Next plate 80 kg" comes from `marks` with `weightGoal`. While loading, or offline without a kept copy, the row shows the planned weight and the line is left out. A plan change makes these queries stale. `ItemEditor` is the sheet on the phone, the right column on the desktop.

**Added 2026-12-18 (owner's decisions), spec §7:**

1. *Supersets on the phone.* The exercise sheet has "Make a superset with <name>": the next exercise of the same section, else the one before it; neither (or a superset there): the button is left out. Sets, weight and rest come from the first of the two, cues of both are kept, and the sheet then shows the new superset. The superset sheet has "Split superset" (`splitGroup(doc, groupId, ids)` in `ops.ts`): each member becomes an exercise again, in the same place and order, with one set per round, its target, weight, side and cues, and the round's rest. Both are one revision with the Undo toast. The desktop column has the same two buttons.
2. *Arrows instead of "Move up" and "Move down".* In the phone's Edit mode every row has an up and a down arrow button, 44 px each. After a move the row scrolls into view if it left it and is highlighted for about a second (no animation with reduced motion), and focus stays on the arrow pressed, or on the other one if that arrow is now off. The buttons inside the exercise go, on the desktop too, where the selected row carries the same arrows beside drag and Alt with the arrow keys (WCAG 2.5.7 needs a way without dragging). A superset is one row to the arrows: it moves whole, and an exercise steps over it, never into it. At a section's edge the row goes to the neighbouring section; at the first and last place of the workout the arrow is off. Arrows never change the day: "Copy to…" and desktop drag do. Closes follow-up P7.

Tests for both: `ops.test` (split, pair with the one before, cues kept, pair then split keeps exercises, order and weights; a gone id gives no ops), `ItemEditor.test`, `PlanEditor.test` (arrows, edges, superset as one, highlight, focus, no "Move up" in the sheet), `plan.spec` on the phone.

- [ ] **Step 1: Failing tests:** `/plan` with an active plan shows its week, without one the list; All plans: the active one with its days and minutes, others with "Follow this plan", delete; a week day: its exercises with sets and weight, minutes, "Rest day"; "Start Day B" only when offered; phone "Edit"; edit exercise as spec §7: each stepper changes all sets in one revision (reps are two steppers, fewest and most, each for all sets: the owner asked for fewest on 2026-12-21; fewest above most raises most, most below fewest lowers fewest), unequal sets say "Different in each set" and keep their rows, "Starting weight" beside "You're at 75 kg", planned weight while figures load, warm-up, heavier warm-up, increase, superset rounds and rest all still reachable, next plate line (not for a held or unweighted lift), swap, remove; "Copy to…" and Option-drag still copy (added 2026-12-21, `copyItem`); history rows with who, what, when, Undo; undo conflict: "Undo anyway", "Restore the plan as it was", Cancel; plan settings as grouped rows. The existing plan tests keep passing with new labels.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement to `plans-*`, `week-*`, `edit-exercise-phone`, `plan-history-*`. **Step 4:** Run, PASS. **Step 5:** Commit `feat(plan): the plan screens in the new look`.

---

### Task 6: In the browser

**Files:** Modify `e2e/{today,plan,offline,delete}.spec.ts`; create `e2e/new-account.spec.ts`.

- [ ] **Step 1: Write:** a new account takes the sample plan, finishes a one-set workout, and Today shows the first plate; the demo account's Today with all sections at 1440 and 390; offline with the clock moved to the next day: choose a workout and start it; plan edited in a second tab, focus returns to the first: the new workout shows (Review Focus 5); edit, undo, history, follow another plan, delete; axe on every screen below at both sizes and at 200% text.
- [ ] **Step 2:** Run `make check`, `make e2e`. Expected: PASS. **Step 3:** Compare with the pictures as in plan 1 Task 9 Step 5. **Step 4:** Privacy audit, commit, ask the owner before the pull request.

## Every rule and screen has a test

| Rule or screen | Test |
|---|---|
| Which plate, nearly yours, held lifts | `test_today_board.py` |
| Last two weeks, plates won, left out when empty | `TodayScreen.test` |
| Last time and today per row, supersets, warm-up row | `WorkoutRows.test` |
| Offline on any day | `offlineToday.test`, `offline.spec` |
| `today-desktop`, `today-phone` | `TodayScreen.test`, `today.spec` |
| `today-waiting-desktop`, `today-waiting-phone` | `TodayScreen.test`, `test_waiting_workout_is_offered` (plan 1) |
| `today-nothing-planned-desktop`, `today-nothing-planned-phone` | `TodayScreen.test` |
| `today-offline-phone` | `TodayScreen.test`, `offline.spec` |
| `new-account-desktop`, `new-account-phone` | `FirstDay.test`, `new-account.spec` |
| `plans-desktop`, `plans-phone` | `PlanList.test`, `plan.spec` |
| `week-desktop`, `week-phone`, `edit-exercise-phone` | `PlanWorkspace.test`, `ItemEditor.test`, `plan.spec` |
| `plan-history-desktop`, `plan-history-phone`, undo conflict | `HistoryScreen.test`, `UndoConflict.test`, `plan.spec` |
| Plan settings | `PlanSettings.test`, `plan.spec` |
| Week number, workouts done | `planWeek.test`, `test_plans_api.py` |
| Every editor control still there | `ItemEditor.test` |
| Make and split a superset, arrows in Edit mode | `ops.test`, `ItemEditor.test`, `PlanEditor.test`, `plan.spec` |
| `no-connection-phone` | `TodayScreen.test` |
