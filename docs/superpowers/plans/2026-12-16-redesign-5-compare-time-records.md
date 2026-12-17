# Redesign 5: Compare, Time, Records and the month page. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The last three Progress views, a page for every past month, and the old look removed.

**Architecture:** Pure functions over the training log of plan 4, one route each. The month page is worked out when opened, never stored. The last task deletes the old colour names and styles and proves nothing uses them.

**Tech Stack:** The existing stack.

**Spec:** `docs/superpowers/specs/2026-12-16-redesign-design.md` §6, §9.

## Global Constraints

All of plan 1's and plan 4's Global Constraints hold. Also: fewer is stated plainly, never in red and never as a warning.

## Review Focus

1. **31 March.** "This month against last" compares with 1 to 28 February, and the sentence names both ranges. Test: Task 1.
2. **January.** Last month is December of the year before; the month page shows the year. Tests: Tasks 1 and 3.
3. **A workout left open for a night.** One 14-hour workout must not bend the usual length. Test: Task 2.
4. **Equal records on two days.** The first day keeps it. Test: Task 3.
5. **The month card on two devices.** Closing it on the phone closes it on that phone only; it is gone everywhere after the 7th. Test: Task 5.

---

### Task 1: Compare

**Files:** Create `progress/compare.py`, `tests/progress/test_compare.py`. Modify `progress/routes.py`. 100%: `compare.py`.

```python
Span = Literal["month", "4w", "12w", "1y"]
class Range(BaseModel): first: date; last: date
class Totals4(BaseModel): workouts: int; sets: int; volume_kg: Decimal; personal_bests: int
class LiftChange(BaseModel): slug: str; name: str | None; before: SetFigures; now: SetFigures; result: Result
class Comparison(BaseModel):
    now: Range; before: Range; totals_now: Totals4; totals_before: Totals4
    lifts: list[LiftChange]; went_up: int; ready: bool
def ranges(span: Span, today: date) -> tuple[Range, Range]
def compare_view(log: TrainingLog, span: Span) -> Comparison
GET /api/v1/progress/compare?span=month -> Comparison
```

Month: the 1st to today against the 1st to the same day, at most the last day of that month. 4w, 12w, 1y: that many weeks of seven days ending today against the same length right before. A lift's figure is its heaviest set (else most reps, longest, farthest); `went_up` counts `result == "better"` by that figure. Order: largest relative change first. `ready` is true when both ranges have a workout.

- [ ] **Step 1: Failing tests:** `ranges` on 16 December, 31 March 2026 (to 28 February), 29 February 2028, 5 January, 1 December (one day each), and for 4w that the two touch without overlap; totals; a lift in one range only is left out; a lighter lift is `less` and last; equal is `same`; a plank in seconds; not ready with one month; routes: each span, 422, 401, cross-user, empty.
- [ ] **Step 2–4:** FAIL, implement, `make gen-api`, PASS. **Step 5:** Commit `feat(progress): compare two periods`.

---

### Task 2: Time

**Files:** Create `progress/time_view.py`, `tests/progress/test_time_view.py`. Modify `progress/routes.py`. 100%: `time_view.py`.

```python
class TimedWorkout(BaseModel): session_id: UUID; day: date; workout_name: str; actual_s: int; predicted_s: int | None
class UsualLength(BaseModel): workout_name: str; predicted_s: int | None; actual_s: int; count: int
class SetGap(BaseModel): slug: str; name: str | None; seconds: int
class SectionTime(BaseModel): name: str | None; seconds: int
class TimeView(BaseModel):
    workouts: list[TimedWorkout]; within: int; predicted: int; usual: list[UsualLength]
    gaps: list[SetGap]; sections: list[SectionTime]
def time_view(log: TrainingLog, p: Period, workout: str | None) -> TimeView
GET /api/v1/progress/time?period&workout -> TimeView
```

- `within`: workouts at most 5 minutes from their prediction; `predicted`: how many have one. Headline "27 of 32 within 5 minutes of the plan".
- Left out of everything: no end time, or longer than 4 hours and more than three times the prediction.
- Usual is the median per workout name, with the latest prediction.
- Gap: median seconds between the `completed_at` of two sets following each other in the same item, same session, next `set_index`; for a one-sided set the later side. Needs 5 gaps. Gaps over 20 minutes, and gaps of 0 or less (a set removed and logged again), are left out. The six lifts with most sets.
- Sections: median over workouts of last `completed_at` − first `started_at` of each section, names as in the plan, most first; sets without a section are left out.

- [ ] **Step 1: Failing tests** for each line above, with the 14-hour workout (Review Focus 3), a workout without prediction, two medians with an even count, sections without a name, an empty account, and route tests.
- [ ] **Step 2–4:** FAIL, implement, PASS. **Step 5:** Commit `feat(progress): how long workouts take`.

---

### Task 3: Records and the month

**Files:** Create `progress/recap.py`, `tests/progress/test_recap.py`. Modify `progress/routes.py`, `tests/security/test_cross_user.py` (`owner_ids["month"]`). 100%: `recap.py`.

```python
class RecordRow(BaseModel): slug: str; name: str | None; figures: SetFigures; day: date; session_id: UUID
class Highlights(BaseModel):
    heaviest_day: DayVolume | None; most_sets_week: WeekSets | None; strongest_weekday: int | None
class RecordsView(BaseModel): records: list[RecordRow]; highlights: Highlights; months: list[MonthLine]
class MonthLine(BaseModel): month: str; workouts: int; volume_kg: Decimal; plates: int     # newest first
class MonthPage(BaseModel):
    month: str; workouts: int; sets: int; volume_kg: Decimal; plates: list[WonPlate]; stacks: list[WallStack]
    improved: list[Improved]; heaviest: HeaviestWorkout | None
GET /api/v1/progress/records -> RecordsView        # newest first, all of them
GET /api/v1/progress/months/{month} -> MonthPage   # "2026-11"
```

Only full past months with a workout have a line and a page. `improved` in a month: the best estimated max in the month against the best before it, only lifts with both, at most four, only increases; lifts without weight by reps, seconds or meters. `strongest_weekday`: highest average weight per workout, at least three workouts on that day, ties to the earlier day.

- [ ] **Step 1: Failing tests:** records newest first, equal weight later is no record (Review Focus 4); highlights and their ties; weekday needs three; months leave out the current one and empty ones; November page with exact numbers; January after December (Review Focus 2); first month ever has no `improved`; a month's plates by the day won; `2026-13`, `abc` are 422, the current month, a future and an empty month 404 `month_not_found`; signed out; user B asking A's month gets 404 and none of A's data.
- [ ] **Step 2–4:** FAIL, implement, PASS. **Step 5:** Commit `feat(progress): records and month pages`.

---

### Task 4: The three views

**Files:** Create `features/progress/{CompareView,TimeView,RecordsView,SpanMenu}.tsx`. Modify `api/progress.ts`, `ProgressFrame.tsx`. Tests.

- [ ] **Step 1: Failing tests.** Compare: "12 of 12 lifts went up", both ranges in words, four numbers with "November 13, 2 fewer now" or "the same", lift changes; its own menu This month, 4 weeks, 12 weeks, A year; not ready: "Compare opens with your second month". Time: headline, columns with the plan line, filter by workout, usual length, "From one set to the next", "Where the minutes go"; under three workouts: "Time opens after three workouts"; none predicted: the headline is the usual length. Records: the newest one with its plate, hall with 12 rows (8 on the phone) and "All 44 records", last month with its plates, highlights left out one by one when empty; none: "Your first record is close". No red class anywhere in the three views.
- [ ] **Step 2–4:** FAIL, implement to `progress-compare-*`, `progress-time-*`, `progress-records-*`, `first-weeks-1-compare|time|records-phone`, PASS. **Step 5:** Commit `feat(progress): compare, time and records`.

---

### Task 5: The month page and its card on Today

**Files:** Create `features/progress/MonthScreen.tsx`, `features/today/MonthCard.tsx`; route `/progress/months/$month`. Tests.

`MonthCard`: a line on Today, "Your November is ready. 13 workouts and 66 tonnes.", with Open and Close, from day 1 to 7 of a month in the user's zone, if the last month has a page; opened or closed is kept in localStorage `gt.month-seen` as the month.

- [ ] **Step 1: Failing tests:** page content in the picture's order; sections left out when empty; Back to Records; 404 shows the not-found text; the card on the 1st and 7th, not on the 8th, not after Open or Close, again next month (Review Focus 5); never during a workout.
- [ ] **Step 2–4:** FAIL, implement to `month-*`, PASS. **Step 5:** Commit `feat(progress): a page for each past month`.

---

### Task 6: Remove the old look

**Files:** `styles/tokens.css`, `styles/base.css`, every file still using an old name; `styles/old-look.test.ts`; `docs/architecture.md`, `README.md` (text, picture), `docs/superpowers/followups/2026-12-stage-1.md`.

- [ ] **Step 1: Failing test** `old-look.test.ts`: no file in `src` holds an alias name of plan 1 Task 5, a hex colour outside `tokens.css` and the logo, "Golos" outside the plate font, or a CSS class no component uses.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Delete aliases and dead rules. **Step 4:** Run, PASS; every e2e spec passes; the built CSS is smaller than before plan 1. **Step 5:** Commit `refactor(web): remove the old look`.

---

### Task 7: The last check

**Files:** Create `frontend/e2e/all-screens.spec.ts`; modify `backend/tests/progress/test_five_years.py`.

- [ ] **Step 1:** Add compare, time, records and a month to the five-year test (2 s, constant queries).
- [ ] **Step 2:** `all-screens.spec.ts`: one list of the 91 names in `docs/design/redesign/source/list.mjs`, each with the state that shows it; the test fails if a name has no entry. Each: opens, axe clean, no sideways scroll, a picture as a test artifact. Today, Progress and the workout also with Ukrainian exercise names of 40 letters.
- [ ] **Step 3:** `make check`, `make e2e`. Expected: PASS. Compare all pictures once more, side by side.
- [ ] **Step 4:** Give the owner the iPhone list of spec §9. Privacy audit, commit, ask before the pull request.

## Every rule and screen has a test

| Rule or screen | Test |
|---|---|
| Month against month, spans, only lifts in both | `test_compare.py` |
| Within 5 minutes, usual length, set to set, sections, no "rest taken" | `test_time_view.py`, `TimeView.test` |
| Records, highlights, months | `test_recap.py` |
| Month card days 1 to 7, closed once | `MonthCard.test` |
| Opens later: second month, three workouts, first best | `CompareView.test`, `TimeView.test`, `RecordsView.test` |
| Fewer is not red | `CompareView.test` |
| Old look gone | `old-look.test.ts` |
| `progress-compare-desktop`, `progress-compare-phone`, `first-weeks-1-compare-phone` | `CompareView.test`, `all-screens.spec` |
| `progress-time-desktop`, `progress-time-phone`, `first-weeks-1-time-phone` | `TimeView.test`, `all-screens.spec` |
| `progress-records-desktop`, `progress-records-phone`, `first-weeks-1-records-phone` | `RecordsView.test`, `all-screens.spec` |
| `month-desktop`, `month-phone` | `MonthScreen.test`, `all-screens.spec` |
| All 91 screens | `all-screens.spec` |
