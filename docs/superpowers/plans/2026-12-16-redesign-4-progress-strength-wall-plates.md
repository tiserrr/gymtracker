# Redesign 4: Progress with Strength, Wall and Plates. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three of the six Progress views, past workouts that can be opened and fixed, and the plate on an exercise's page.

**Architecture:** One loader reads the user's whole training log in a fixed number of queries. Every view is a pure function of that log, a period and a lift. The browser only draws. Charts are hand-written SVG with one shared frame for hover, keyboard and table.

**Tech Stack:** The existing stack.

**Spec:** `docs/superpowers/specs/2026-12-16-redesign-design.md` §4.6, §5, §6. Use the dataviz skill before drawing charts.

## Global Constraints

All of plan 1's Global Constraints hold. Also:

- Percent is shown only where spec §6 defines it. Never divide by zero; never show NaN, "0 kg" for a lift without weight, or a dash.
- Every chart: title in words, exact values on hover, tap, focus and arrow keys, "Show as table" with the same numbers, no second axis.
- The server sends kilograms; the browser converts. Plates come in the user's unit.

## Review Focus

1. **Getting weaker.** After a break a lift is lighter: the line goes down under zero percent, the words say "3% down", nothing is red. Tests: Tasks 2 and 6.
2. **Only timed or bodyweight exercises.** Strength shows seconds and reps, Plates shows workouts and no weight plates. Tests: Tasks 2 and 4.
3. **A lift chosen, then a period in which it was not trained.** The view says so and offers "All". Test: Task 6.
4. **A day with two workouts, and a workout past midnight.** Two stacks; the day is the one it started on. Test: Task 3.
5. **An old workout fixed on the phone without signal, then the same set on the desktop.** The newest edit wins and the page shows it. Test: Task 8.

---

### Task 1: The training log

**Files:** Create `backend/src/gymtracker/progress/{log,periods}.py`, `backend/tests/progress/{test_log,test_periods}.py`. Both on the 100% list.

**Interfaces, consumes:** `SetFact`, `personal_bests` (plan 2). **Produces:**

```python
# periods.py
PeriodKey = Literal["4w", "12w", "1y", "all"]
@dataclass(frozen=True)
class Period:
    first: date | None      # None: from the start
    last: date
def period(key: PeriodKey, today: date) -> Period    # starts on a Monday, includes this week; 1y = 52 weeks
def monday(day: date) -> date

# log.py
@dataclass(frozen=True)
class LoggedSession:
    index: int; id: UUID; day: date; weekday: int; workout_id: str; workout_name: str
    duration_s: int | None; predicted_s: int | None
    sets: list[LoggedFact]               # plan 2, read by `load_facts`
@dataclass(frozen=True)
class Lift:
    slug: str; name: str | None; equipment: str; primary: list[str]; secondary: list[str]
    measure: str; pattern: str; unilateral: bool
@dataclass(frozen=True)
class TrainingLog:
    sessions: list[LoggedSession]; lifts: dict[str, Lift]; records: set[str]; units: Units; today: date
    def within(self, p: Period) -> list[LoggedSession]: ...
async def load_log(db: AsyncSession, now: datetime) -> TrainingLog
```

`records` is worked out over the whole history, before any period is cut. A lift whose library row is gone is inferred from its sets, as `_infer_measure` does today.

- [x] **Step 1: Failing tests:** `period("4w", Wed 16 Dec 2026)` starts 23 Nov, `12w` 28 Sep, `1y` 22 Dec 2025, `all` None; on a Monday and on a Sunday; only finished sessions and live working sets; a session started 23:40 belongs to that day in the user's zone; two sessions on a day keep their order; a deleted custom exercise stays; user B's sets never appear; at most 6 queries for 3 and for 40 lifts.
- [x] **Step 2:** Run, FAIL. **Step 3:** Implement with column tuples, not ORM rows. **Step 4:** Run, PASS. **Step 5:** Commit `feat(progress): read the whole log once`.

---

### Task 2: Strength

**Files:** Create `backend/src/gymtracker/progress/trend.py`, `backend/tests/progress/test_trend.py`. Modify `progress/{routes,queries}.py`, `test_progress.py`. 100%: `trend.py`.

**Interfaces, produces:**

```python
Result = Literal["first", "better", "same", "less"]
def best_set(sets: Sequence[SetFact]) -> SetFact | None            # spec §5.5
def compare(now: SetFact, before: SetFact) -> Result
def main_lifts(log: TrainingLog, p: Period) -> list[str]           # four weighted, most working sets; ties by slug
class StrengthLine(BaseModel):
    percent: float | None; lifts: list[str]; points: list[WeekPercent]  # WeekPercent(week, percent)
    sessions_missing: int                                          # 0 when percent is there
def strength(log, p) -> StrengthLine
class Improved(BaseModel): slug: str; name: str | None; percent: float; first: SetFigures; now: SetFigures
def most_improved(log, p) -> list[Improved]
class FirstLatest(BaseModel): slug: str; name: str | None; first: SetFigures; now: SetFigures; sessions: int; result: Result
def first_latest(log, p) -> list[FirstLatest]
class RepBest(BaseModel): reps: int; kg: Decimal; day: date
def rep_bests(log, slug, p) -> list[RepBest]
class Pace(BaseModel): weeks: int
def pace(points: Sequence[tuple[date, Decimal]], goal: Decimal) -> Pace | None
class LiftRow(BaseModel): slug: str; name: str | None; best: SetFigures; results: list[Result]   # last 6, oldest first
def lift_rows(log, p) -> list[LiftRow]                              # most sets first

GET /api/v1/progress/strength?period=12w -> Strength(line, improved, first_latest, lifts, summary_lift: str | None)
GET /api/v1/progress/exercises/{slug}?period= -> ExerciseProgress += rep_bests, goal: LiftGoal | None,
    pace_weeks: int | None, results: list[Result], records_count: int
```

`from` and `to` of the old route stay. `summary_lift` is the first main lift, for the sections under the overall line. The old `trained_exercises` list is replaced by `lift_rows`; its route and P8 go. `tests/security/test_cross_user.py` uses that route to prove the owner sees their own marker: move that check to `/progress/strength`. Phones with the old version still open show an error on the old list until they reload; accepted.

**Algorithms.**
- Session value of a lift: its best estimated max (Epley) that day; one-sided: the lower side's.
- Percent of a lift: (mean of the last three values − mean of the first three) ÷ mean of the first three, in the period; the headline is the mean over the main lifts, rounded to a whole percent by the browser. `sessions_missing` is the largest of 6 − sessions over the main lifts, at least 0; with no main lift the percent is None and `sessions_missing` 6.
- A week's point uses the last three values up to its Sunday; points start in the first week every main lift has three. Weeks with no session of any main lift have no point.
- Pace: ordinary least squares of heaviest kg against days over the last eight sessions, at least four and at least two different days; `weeks = ceil((goal − latest best) ÷ slope per week)`; None when the slope is 0 or less, or over 52 weeks.

- [x] **Step 1: Failing tests** with hand-made logs: one lift 100, 100, 100, 110, 110, 110 gives 10.0; two lifts +10% and −16% give −3.0 (Review Focus 1); five sessions give None and missing 1; the week points of a three-week example, each value; a skipped week has no point; most improved leaves out one session, orders, at most six; `rep_bests` for 80 × 6, 75 × 8, 60 × 12 gives 1, 3, 5, 6: 80 reduced to 6: 80, 8: 75, 12: 60 (lower rows with the same weight left out); pace 70, 72.5, 75, 77.5 weekly to 80 gives 1; level, falling, three sessions, 53 weeks give None; `compare` by seconds, meters, reps, and a lift that changed from no weight to weight compares by weight; results of eight sessions are the last six; only planks and push-ups: no main lift, `first_latest` in seconds and reps (Review Focus 2); nothing at all: empty lists, no error. Routes: each period, 422 for `period=2w`, 401, empty account, unknown slug 404, cross-user. A `slug` given as a query parameter (Tasks 3 and 4) gets its own cross-user test with A's custom exercise: 404 `exercise_not_found`. Everywhere a slug is known if it is in the library or the user has logged sets for it, so a deleted exercise still opens.
- [x] **Step 2:** Run, FAIL. **Step 3:** Implement. **Step 4:** `make gen-api`, run, PASS. **Step 5:** Commit `feat(progress): strength over time`.

---

### Task 3: Wall

**Files:** Create `progress/wall.py`, `tests/progress/test_wall.py`. Modify `progress/routes.py`, `training/volume.py` (share the weights). 100%: `wall.py`.

**Interfaces, produces:**

```python
class WallStack(Stack): lifts: list[str]     # slug of each block, beside `blocks`
class WeekTotal(BaseModel): week: date; volume_kg: Decimal
class MuscleSets(BaseModel): muscle: str; sets: Decimal
class Balance(BaseModel): push: int; pull: int; front: int; back: int
class WallView(BaseModel):
    sets: int; volume_kg: Decimal; stacks: list[WallStack]; weeks: list[WeekTotal]
    muscles: list[MuscleSets]; balance: Balance; lift_sets: int | None
def wall(log: TrainingLog, p: Period, slug: str | None) -> WallView
GET /api/v1/progress/wall?period&slug -> WallView
```

Push and pull come from `Lift.pattern`; front is a main muscle `quadriceps`, back `hamstrings` or `glutes`; a set that is both counts in both. Weeks without training are left out. Muscles: main 1, helping ½, most first.

- [x] **Step 1: Failing tests:** counts and volume of a small log; a one-sided set is one block and both halves in the volume; records brass although the earlier best lies before the period; blocks in the order done; two workouts on a day are two stacks (Review Focus 4); a session with no working set gives no stack; ½ for helping muscles; balance; a plank counts as a set with no volume; `slug` sets `lift_sets` and changes nothing else; empty; route tests as in Task 2.
- [x] **Step 2–4:** FAIL, implement, `make gen-api`, PASS. **Step 5:** Commit `feat(progress): the wall of every set`.

---

### Task 4: Plates

**Files:** Create `progress/plates_view.py`, `tests/progress/test_plates_view.py`. Modify `progress/routes.py`. 100%: `plates_view.py`.

**Interfaces, produces:**

```python
class Road(BaseModel): slug: str; name: str | None; last: WonPlate | None; goal: LiftGoal; far: Decimal; pace_weeks: int | None
class MonthCount(BaseModel): month: str; count: int      # "2026-11"
class PlatesView(BaseModel):
    road: Road | None; ladder: list[Decimal]             # plates from the start to the next, for the chart
    points: list[HeaviestPoint]                          # HeaviestPoint(day, kg, record)
    plates: list[WonPlate]; months: list[MonthCount]; coming: list[LiftGoal]   # workouts, lifted
def plates_view(log: TrainingLog, p: Period, slug: str | None) -> PlatesView
GET /api/v1/progress/plates?period&slug -> PlatesView
```

Without `slug` the road is the lift with the highest fraction among those trained in the last 8 weeks, else of all. The collection always holds every plate; the period cuts only points and months. Months with no plate between two with some are 0; none before the first.

- [x] **Step 1: Failing tests:** road of 75 with start 62.5: last 70, next 80, far 90; no plate yet: `last` None; a lift without ladder as `slug`: road None, its points None, rest there (Review Focus 2); collection newest first with workouts and lifted plates and their days; months; pounds; a held lift still has its road here; empty account: only `coming` with the 1-workout plate; route tests.
- [x] **Step 2–4:** FAIL, implement, PASS. **Step 5:** Commit `feat(progress): the road to the next plate`.

---

### Task 5: Charts

**Files:** Rewrite `components/charts/LineChart.tsx`; create `charts/{ChartFrame,Columns,HorizontalBars,ResultBars,Split}.tsx`, `styles/charts.css` (+ tests). Keep `ChartTable.tsx`, `dates.ts`, `useChartScale.ts`.

**Interfaces, produces:**

```ts
ChartFrame: { title: string; columns: string[]; rows: (string | number)[][]; children }   // the table switch
LineChart: { title; points: { x: Date; y: number; record?: boolean; label?: string }[]; format(y): string;
             levels?: { y: number; label: string; won: boolean }[]; zero?: boolean }
Columns: { title; items: { label: string; value: number; target?: number; detail: string }[]; format(v): string }
HorizontalBars: { title; items: { label: string; value: number }[]; format(v): string }
ResultBars: { results: Result[] }        // hidden from screen readers; the row's text says it
Split: { left: { label; value }; right: { label; value } }
```

- [x] **Step 1: Failing tests:** the y range includes every point, negative ones and, with `zero`, 0; one point draws a dot and no line; equal values do not divide by zero; a gap in weeks is bridged, not drawn as zero; arrow keys, Home and End move the marker and announce "9 December: 75 kg, personal best"; tap shows, Escape hides; record dots have the ink outline class; levels draw at their height with won or not; the table holds the same numbers as the chart; 200 points at 350 px keep at most 6 dates on the axis; `Columns` shows a target line only when given; reduced motion.
- [x] **Step 2–4:** FAIL, implement to spec §2.1 and the pictures, PASS. Values: line 2.5 px, record dot 10 px with 2 px ink outline, columns at most 24 px with radius 3, grid ink 12%. Delete the old chart styles.
- [x] **Step 5:** Commit `feat(web): charts in the new look`.

---

### Task 6: Progress: frame and Strength

**Files:** Remove the old overview: `GET /progress/overview`, its service code, `overviewQuery` and their tests (first check with `grep` that nothing else uses them). Rewrite `features/progress/{ProgressScreen,ExerciseProgress}.tsx`; create `features/progress/{ProgressFrame,LiftList,PeriodMenu,StrengthView}.tsx`, `api/progress.ts`, `styles/progress.css`. Modify `router.tsx`. Tests.

**Produces:** search of `/progress`: `{ view: View; period: PeriodKey; lift?: string }`, defaults `strength`, `12w`; bad values fall back to defaults. `ProgressFrame({ view, children })`. Queries `strengthQuery(period)`, `wallQuery(period, lift)`, `platesQuery(period, lift)`, `exerciseProgressQuery(slug, period)`; saving, editing or deleting a workout makes all of them stale. Views of plan 5 are listed already and say "Coming with the next update" until then.

- [x] **Step 1: Failing tests:** switching the view keeps period and lift, and the address has them; Back goes to the last view; opening an address directly works; phone: strip of six, "All lifts" row opens the list as a sheet; desktop: list with six bars and "Tall bar: better than the time before". Strength: "19% stronger", "3% down" (Review Focus 1), "Level" at 0; not enough yet: "Since your first workout" with first and now, and the sentence "The strength line starts once your main lifts have six sessions each."; one workout: "These are your numbers to beat"; none: one sentence and a link to Today; with a lift: range, sessions, bests, the switch Est. max, Heaviest, Total (reps or seconds for a lift without weight), next plate with pace or without, rep bests, recent sessions with pain only with consent, left and right; a lift not trained in the period: "No Bench press in these 4 weeks" and "Show all" (Review Focus 3); loading, failed, offline.
- [x] **Step 2–4:** FAIL, implement to `progress-strength-*` and `first-weeks-*-strength-*`, PASS. **Step 5:** Commit `feat(progress): strength`.

---

### Task 7: Wall and Plates views, exercise page

**Files:** Create `features/progress/{WallView,PlatesView}.tsx`; modify `features/exercises/ExerciseDetail.tsx`. Tests.

- [x] **Step 1: Failing tests.** Wall: headline, "Your wall starts here." for one workout, a chosen lift keeps its blocks and dims others, "Show older" adds 12 on the phone, months above the first stack of each, tonnes only from the fourth workout, balance left out when a side has none; more than 400 stacks render the newest 100 first. Plates: road, "Reach the weight for one clean rep and the plate is yours." without a pace, chart from the fourth session, collection "22 plates" newest first with lift, value and day, months from the eighth workout, also coming; a lift without plates. Exercise page: plate, "5 kg to the 80", best set, bests, chart, "Open in Progress"; never done: none of them.
- [x] **Step 2–4:** FAIL, implement to `progress-wall-*`, `progress-plates-*`, `first-weeks-*`, `exercise-*`, PASS. **Step 5:** Commit `feat(progress): wall and plates`.

---

### Task 8: A past workout

**Files:** Create `features/progress/PastWorkout.tsx`, `features/progress/pastWorkout.ts` (+ tests). Modify `offline/queue.ts`.

**Interfaces, consumes:** `SetEditor`, `SET_EDIT` semantics of plan 2, GET `/sessions/{id}` and `/summary`. **Produces:**

```ts
toLogged(set: SetOut): LoggedSet      // last time per set comes from the summary's `last_sets`
editPastSet(sessionId: string, set: LoggedSet, values: Partial<SetValues>): Promise<void>  // queue, then sync
removePastSet(sessionId, set): Promise<void>; restorePastSet(sessionId, set): Promise<void>
mergePending(detail: SessionDetail, pending: LoggedSet[]): LoggedSet[]   // the newer of each
```

A set may be in the queue without its session on the phone; it is sent alone. Once accepted, a set without a session on the phone is deleted from the phone, unless it was changed again meanwhile (its pain value must not stay). If the server answers `unknown_session` for it, it is dropped and the sheet says the workout was deleted.

- [x] **Step 1: Failing tests:** opens from a stack, from recent sessions; exercises, sets, last time, length, weight; edit, remove, undo; a removed last set of an exercise removes its heading; offline the edit shows at once with "Not synced yet"; after sending, the store holds no such set, but a second edit made during sending stays and is sent; the newer edit wins in both orders (Review Focus 5); delete asks, then the stack is gone and figures refresh; after an edit the Progress queries refetch.
- [x] **Step 2–4:** FAIL, implement to `past-workout-phone`, PASS. **Step 5:** Commit `feat(progress): open and fix a past workout`.

---

### Task 9: Five years, and in the browser

**Files:** Create `backend/tests/progress/test_five_years.py`, `frontend/e2e/progress-views.spec.ts`; modify `e2e/{progress,delete,fix-set}.spec.ts`.

- [x] **Step 1: Write:** five years of invented workouts (3 a week, 24 sets, 30 exercises, inserted in bulk): strength, wall, plates, board and prepare each answer within 2 s with `period=all`, with the same number of queries as a one-month account. Browser, with the demo account at 1440 and 390: each view, a lift, each period, table, keyboard on a chart, opening and fixing a workout and seeing the number change; a new account after one and three workouts; `period=all` with the five-year wall scrolls without a frame over 100 ms; axe on each.
- [ ] **Step 2:** `make check`, `make e2e`. Expected: PASS. If a query is slow, look at its plan first and add an index by migration only if it helps. **Step 3:** Compare with the pictures as in plan 1 Task 9 Step 5. **Step 4:** Privacy audit, commit, ask the owner before the pull request.

## Every rule and screen has a test

| Rule or screen | Test |
|---|---|
| Strength percent, main lifts, when it starts | `test_trend.py` |
| Most improved, rep bests, pace, results | `test_trend.py` |
| Wall, sets per muscle, balance, weeks without training blank | `test_wall.py` |
| Road, collection, months, coming, days won (ADR 0005 row 19) | `test_plates_view.py`, `test_won_days` |
| Lift and period stay; address | `ProgressFrame.test`, `progress-views.spec` |
| Charts: values, keyboard, table, negative numbers | `components/charts/*.test` |
| Fix a set later; delete | `PastWorkout.test`, `progress-views.spec` |
| Speed and query count | `test_five_years.py` |
| `progress-strength-desktop`, `progress-strength-phone`, `progress-strength-lift-desktop`, `progress-strength-lift-phone` | `StrengthView.test`, `progress-views.spec` |
| `progress-wall-desktop`, `progress-wall-phone`, `progress-wall-lift-desktop` | `WallView.test`, `progress-views.spec` |
| `progress-plates-desktop`, `progress-plates-phone` | `PlatesView.test`, `progress-views.spec` |
| `first-weeks-1-strength-desktop`, `first-weeks-1-strength-phone`, `first-weeks-3-strength-desktop`, `first-weeks-3-strength-phone`, `first-weeks-8-strength-desktop`, `first-weeks-8-strength-phone` | `StrengthView.test` with 1, 3 and 8 workouts; 1 and 3 also in `progress-views.spec` |
| `first-weeks-1-wall-desktop`, `first-weeks-1-wall-phone`, `first-weeks-3-wall-desktop`, `first-weeks-3-wall-phone`, `first-weeks-8-wall-desktop`, `first-weeks-8-wall-phone` | `WallView.test` with 1, 3 and 8 workouts; 1 and 3 also in `progress-views.spec` |
| `first-weeks-1-plates-desktop`, `first-weeks-1-plates-phone`, `first-weeks-3-plates-desktop`, `first-weeks-3-plates-phone`, `first-weeks-8-plates-desktop`, `first-weeks-8-plates-phone` | `PlatesView.test` with 1, 3 and 8 workouts; 1 and 3 also in `progress-views.spec` |
| `exercise-desktop`, `exercise-phone` | `ExerciseDetail.test` |
| `past-workout-phone` | `PastWorkout.test` |
