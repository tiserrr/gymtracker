# Redesign 1: new look and the waiting workout. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the app its new look, controls, menu and icon, and offer a planned workout that was not done yet.

**Architecture:** New design tokens and a small set of shared controls replace the old ones; the old colour names stay as aliases until plan 5 removes them, so every screen keeps working on the way. The waiting workout is a pure function of the plan, what was done this week and the day the user started following the plan.

**Tech Stack:** The existing stack. New development tools only: `pytest-cov`, `@vitest/coverage-v8`.

**Spec:** `docs/superpowers/specs/2026-12-16-redesign-design.md` §2, §3, §7, §8. Pictures: `docs/design/redesign/screens/`.

## Global Constraints

These hold for all five redesign plans.

- Read the spec sections named above and open every picture named in a task before writing its screen. Sizes, colours and copy come from the spec; where the spec is silent, from the picture and its source in `docs/design/redesign/source/`. That source is drawing code: read values from it, never import or copy its functions.
- One branch per plan from the newest `main` (`redesign-1` … `redesign-5`), one pull request, never merged by the builder. Opening it needs the owner's yes. A merge deploys.
- Invented data only. Before every push: no real names, emails, server address, domain, home folder paths or health details in the diff and the commits.
- Tests first, seen failing, then code. `make check` passes before every commit; `make e2e` before the pull request.
- Every visible string goes into `frontend/src/i18n/en.json`. Sentence case. The word "missed" never appears.
- Every new route: result, bad input, signed out, another user's data (`tests/security/test_cross_user.py`, also asserting the error code).
- After changing a response model run `make gen-api` and commit `schema.d.ts`.
- New rule modules have 100% line and branch coverage.
- No new runtime dependencies. `exact` pins for development ones.
- Touch targets 44 px; focus visible; every animation off with `prefers-reduced-motion: reduce`.
- Commit messages end with the attribution line the session gives.

## Review Focus

1. **The plan was started mid-week.** Started on Wednesday, plan has Monday, Wednesday and Friday: Monday is not waiting. Test: Task 3.
2. **Midnight and time zones.** Sunday 23:30 in Berlin is still this week; 00:30 on Monday starts a new one, whatever the server's date. A daylight-saving change does not move a day. Test: Task 3.
3. **A workout deleted after it was done.** It waits again if its day is over. Test: Task 3.
4. **A person with large text.** At 200% text size the menu, buttons and Today wrap and nothing is cut. Test: Task 9.
5. **An old installed app.** A phone that still has the previous version's files gets the new look after one restart and keeps its unsent sets. Test: Task 9.

---

### Task 1: Coverage in `make check`

**Files:** Create `backend/scripts/check_full_coverage.py`. Modify `backend/pyproject.toml`, `backend/uv.lock`, `frontend/package.json`, `frontend/pnpm-lock.yaml`, `frontend/vite.config.ts`, `Makefile`, `.gitignore` (`.coverage`, `coverage.json`), `docs/licences.md` (tool counts).

**Produces:** `make check` fails when coverage falls under the floor. Later plans add their rule modules to the 100% lists.

- [ ] **Step 1:** Add `pytest-cov` (`uv add --dev`) and `@vitest/coverage-v8@5.1.2`. Run `uv run pytest --cov=gymtracker --cov-branch` and `pnpm vitest run --coverage`; note both totals.
- [ ] **Step 2:** Set the floors to those totals rounded down to a whole number: the Makefile's `backend-check` runs `uv run pytest --cov=gymtracker --cov-branch --cov-report=json --cov-report=term --cov-fail-under=N`, never `addopts`, so single test files still run alone; `frontend-check` runs `pnpm test --coverage` with `test.coverage.thresholds` (lines, branches) in Vite. Exclude `schema.d.ts`, `main.tsx`, tests.
- [ ] **Step 3:** 100% list: backend, `[tool.gymtracker] full_coverage = ["training/week.py"]` read by `backend/scripts/check_full_coverage.py`, which runs after pytest on the JSON report and exits 1 naming each uncovered line; frontend, per-file entries in `coverage.thresholds`.
- [ ] **Step 4:** Check the gate works: set a floor to 100 locally, see `make check` fail, put it back.
- [ ] **Step 5:** Run `make check`. Expected: PASS. Commit `build: measure test coverage and hold the floor`.

---

### Task 2: The day a plan was started

**Files:** Create `backend/migrations/versions/0007_plan_followed_since.py`. Modify `plans/models.py`, `plans/service.py`, `plans/routes.py` (call, export), `demo/service.py`. Test `backend/tests/test_plans_api.py`, `test_demo.py`, `backend/tests/test_migration_0007.py`.

**Interfaces, produces:**
- `Plan.followed_since: Mapped[datetime | None]` (timestamptz, null while never followed).
- `activate(db: AsyncSession, plan_id: UUID, at: datetime) -> Plan`: sets `followed_since = at` only if the plan was not active. Every caller passes its clock (`NowDep`).
- Export field `followed_since`.

- [ ] **Step 1: Failing tests**

```python
async def test_activate_stamps_the_day_once(signed_in_client, clock, owner_engine): ...
    # activate at T0, again at T0+3 days while active: followed_since == T0
async def test_coming_back_to_a_plan_starts_again(...): ...
    # A at T0, B at T0+7d, A at T0+14d: A.followed_since == T0+14d
async def test_export_has_followed_since(...): ...
def test_migration_keeps_existing_plans(...): ...
    # at 0006: an active plan created 1 Nov and an inactive one; upgrade: 1 Nov and NULL;
    # downgrade to 0006 and up again: both plans still there
async def test_demo_plan_was_followed_from_its_first_workout(...): ...
```

- [ ] **Step 2:** Run. Expected: FAIL (no column).
- [ ] **Step 3:** Migration 0007: add the column, `UPDATE plans SET followed_since = created_at WHERE is_active`. Downgrade drops it. The demo passes the first session's start to `activate`. In `test_migration_0007.py` drive Alembic as the owner role, on its own database created and dropped by the test.
- [ ] **Step 4:** Run the tests and `make migrate-roundtrip`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(plans): remember the day a plan was started`.

---

### Task 3: Which workout waits

**Files:** Create `backend/src/gymtracker/training/week.py`, `backend/tests/training/test_week.py`.

**Interfaces, produces** (pure, no database):

```python
State = Literal["today", "waiting", "done", "upcoming", "open"]  # open: no day, or before following

@dataclass(frozen=True)
class Planned:
    id: str
    weekday: int | None  # 0 = Monday

@dataclass(frozen=True)
class DayState:
    id: str
    state: State
    done_on: date | None

@dataclass(frozen=True)
class Week:
    days: list[DayState]          # in plan order
    offered: list[str]            # today's own first, else the oldest waiting; empty: nothing
    next: tuple[str, date] | None # the next workout after the offered ones

def week(planned: Sequence[Planned], done: Mapping[str, date], today: date,
         followed_from: date | None) -> Week: ...
```

`done` holds each workout's latest finished day in this Monday-to-Sunday week. All of today's own workouts not done yet are offered. A waiting one is offered alone, only when today has none of its own left. `followed_from` None counts as today.

- [ ] **Step 1: Failing tests.** Plan: A Monday, B Wednesday, C Friday; week of 7 December 2026; followed since 1 November unless said.

| Test | Today, done | Expect |
|---|---|---|
| `test_own_day_first` | Wed, none | offered `[B]`; A waiting; next `(C, 11 Dec)` |
| `test_waits_from_the_day_after` | Thu, A | B waiting and offered; next C |
| `test_oldest_waiting_first` | Thu, none | offered `[A]`, B waiting |
| `test_waits_until_sunday_ends` | Sun 13, A and B | offered `[C]` |
| `test_monday_is_a_new_week` | Mon 14, none | offered `[A]`, nothing waiting |
| `test_done_early_is_done` | Fri, A, B, and C on Thu | offered `[]`; C done on 10 Dec; next `(A, 14 Dec)` |
| `test_own_day_done_offers_the_waiting_one` | Wed, B | offered `[A]` |
| `test_nothing_left` | Tue, A | offered `[]`; next `(B, 9 Dec)` |
| `test_started_midweek` | Thu, followed from Wed 9 | A is `open`; B waiting |
| `test_start_day_counts` | Wed, followed from Wed 9 | offered `[B]` |
| `test_two_on_one_day` | Mon with A and D | offered `[A, D]` |
| `test_workout_without_day` | one with weekday None | `open`, never offered, never next |
| `test_no_days_at_all` | all None, and no workouts | offered `[]`, next None |

- [ ] **Step 2:** Run `uv run pytest tests/training/test_week.py`. Expected: FAIL (no module).
- [ ] **Step 3:** Implement `week`.
- [ ] **Step 4:** Run with coverage. Expected: PASS, 100%.
- [ ] **Step 5:** Commit `feat(training): which workout of the week is offered`.

---

### Task 4: Today's answer knows the week

**Files:** Modify `workouts/today.py`, `workouts/routes.py`, `frontend/src/api/schema.d.ts`. Test `backend/tests/test_today.py`.

**Interfaces, produces:**

```python
class TodayWorkout(BaseModel):
    workout_id: str; name: str; predicted_s: int
    reason: Literal["weekday", "waiting", "next_in_rotation"]
class WeekWorkout(BaseModel):
    workout_id: str; name: str; weekday: int | None; predicted_s: int
    state: State; done_on: date | None
class NextWorkout(BaseModel):
    workout_id: str; date: date | None
class Today(BaseModel):
    plan_id: UUID | None; workouts: list[TodayWorkout]; week: list[WeekWorkout]
    next: NextWorkout | None; done_this_week: int; active_session_id: UUID | None
```

`week` lists every workout of the plan. For a rotation all states are `open`, `workouts` has the next one, `next` is None. `done_this_week` counts finished sessions of any plan since Monday.

- [ ] **Step 1: Failing tests:** `test_waiting_workout_is_offered` (log Day A on Monday, ask on Thursday: Day B, reason `waiting`); `test_deleted_workout_waits_again` (log B on Wednesday, ask on Thursday: not offered; delete the session: offered); `test_week_follows_the_users_zone` (Asia/Tokyo: a session at Sunday 15:30 UTC belongs to Monday; Europe/Berlin at Sunday 23:30 local is still the old week; the week of 25 October 2026 with its clock change has seven days); `test_sessions_of_another_plan_do_not_count_as_done`; `test_unfinished_session_is_not_done`; `test_rotation_as_before`; `test_no_plan_has_an_empty_week`; `test_today_signed_out_is_401`. The existing `test_today_uses_user_timezone` changes on purpose: on its Tuesday, Monday's Day A is now offered as `waiting`. So does `test_today_just_before_midnight`: at Thursday 00:10 in Helsinki Monday's Day A is offered, `["day-a"]`, reason `waiting`. The cross-user listing check covers the route already.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with one query for this week's finished sessions of the plan, then `week(...)`.
- [ ] **Step 4:** Run, then `make gen-api`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(today): offer a planned workout that still waits`.

---

### Task 5: Tokens, type, icon and logo

**Files:** Rewrite `frontend/src/styles/tokens.css`. Create `styles/tokens.test.ts`, `components/Logo.tsx` (+ test). Copy `docs/design/redesign/brand/{favicon.svg,favicon.ico}` to `frontend/public/`, and `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon-180.png` to `frontend/public/icons/`. Delete `public/icons/icon.svg`, `icon-maskable.svg`, `scripts/make-icons.mjs`. Modify `index.html`, `vite.config.ts`, `main.tsx` (font imports), `styles/base.css`.

**Interfaces, produces:**
- All tokens of spec §2.1 to §2.3 as custom properties, dark values under `.dark`; `--space-1` … `--space-9`; `--radius-row|menu|group|sheet`; motion `--smooth`, `--snappy`, `--drop` (the `linear()` curves below); `--font`, `--font-plate`.
- Classes `.t-large .t-1 .t-2 .t-3 .t-body .t-foot .t-figure .t-clock`.
- `Logo({ size: "menu" | "small" | "large" })`: icon and wordmark as inline SVG, `role="img"`, name "GymTracker".
- `setThemeColor(mode: "light" | "dark"): void` in `lib/themeColor.ts`: `#F6F6F7` or `#111315` (used from plan 2).
- Old names (`--sand`, `--bar`, `--dusk-*`, `--mist-*`, `--soft`, …) as aliases of new tokens in one marked block declared for `:root, .dark`, so they flip inside `.dark`. Old text sizes in px become rem here; `base.css` is converted file-wide by dividing by 16.

Motion: `--smooth: 500ms cubic-bezier(.22,1,.36,1)`, `--snappy: 360ms cubic-bezier(.2,.9,.3,1)`, `--drop: 800ms linear(0, .18 8%, .62 20%, .94 32%, 1.035 42%, 1.02 52%, .995 66%, 1)`.

- [ ] **Step 1: Failing tests.** `tokens.test.ts` reads the CSS and computes contrast: ink, ink-2 and danger at least 4.5 on bg, raised and fill, light and dark; mark-2 at least 3 on bg and raised; on-ink on ink at least 4.5; brass-text on bg at least 4.5. Also: the only weights used in `src/styles` are 400, 500, 600; no font size in px. `Logo.test.tsx`: one image with the name "GymTracker" for each size. `index.test.ts`: `index.html` links `/favicon.svg`, `/favicon.ico` (sizes="32x32") and the touch icon; every file exists in `public/`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Golos Text: import weight 600 only. `viewport-fit=cover`, theme colour `#F6F6F7`, manifest `theme_color` and `background_color` `#F6F6F7`; add `ico` to `globPatterns`.
- [ ] **Step 4:** Run, then `pnpm build` and check `dist/` has the icon files. Expected: PASS.
- [ ] **Step 5:** Commit `feat(web): new colours, type, icon and logo`.

---

### Task 6: Controls

**Files:** Modify `components/{Button,Stepper,Sheet,Dialog,ConfirmDelete,Field,EmptyState,ErrorState}.tsx`. Create `components/{Segmented,Switch,Menu,Toast,Icon,Row}.tsx`, each with a test, and `styles/controls.css`. Remove their old rules from `base.css`.

**Interfaces, produces:**

```ts
Button: { variant?: "primary" | "secondary" | "danger" | "danger-filled"; size?: "workout" | "regular" | "small";
          block?: boolean; busy?: boolean } & ButtonHTMLAttributes   // default secondary, regular
buttonClass(variant, size, block): string
IconButton: { icon: IconName; label: string; size?: "regular" | "small" }
Segmented<T extends string>: { options: { value: T; label: string }[]; value: T; onChange(v: T): void; label: string; scroll?: boolean }
Switch: { checked: boolean; onChange(v: boolean): void; label: string; hint?: string }  // the whole row
Stepper: { value: number | null; step: number; min?: number; max?: number; unit?: string; label: string; size?: "workout" | "list"; onChange(v: number | null): void }
Sheet: { title: string; onClose(): void; side?: boolean; children }  // sheet under 900 px, 480 px dialog above; side: right panel
Menu: { label: string; items: { label: string; onSelect(): void; checked?: boolean }[]; trigger: ReactNode }
Toast: { message: string; actionLabel?: string; onAction?(): void; onGone(): void }  // 6 s, pauses on focus and hover
Icon: { name: IconName }  // minus plus close back chevron-right chevron-down search sound sound-off play tick settings today plan progress exercises
Row: { leading?, title, detail?, trailing?, to?: LinkProps, onClick? }
```

Old `Button` variants `main`, `quiet` are replaced at every call site in this task.

- [ ] **Step 1: Failing tests** (keyboard and roles): Segmented is a radio group, arrow keys move; Switch has role `switch`, a click anywhere on the row toggles; Stepper repeats while held (fake timers: after 400 ms, then each 90 ms), stops at min and max, a typed `62,5` is 62.5, an empty field is null; Sheet traps focus, closes on Escape, on Close and on a 120 px drag of the grabber, and gives focus back; Menu opens with Enter, arrows move, Escape closes and returns focus; Toast leaves after 6 s but not while focused; a busy Button keeps its name, is `aria-busy` and ignores clicks.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement to spec §2.4.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(web): the new controls`.

---

### Task 7: Menu, tab bar and page frame

**Files:** Modify `components/{AppShell,Sidebar,BottomNav,navItems,DemoBanner}.tsx|ts`, `features/placeholders/Page.tsx`, `router.tsx`. Create `styles/shell.css`. Test `components/AppShell.test.tsx`.

**Interfaces, produces:** `NAV_ITEMS: { to, label, icon }[]` (Today, Plan, Progress, Exercises) for both menus; `Page({ title, subtitle?, tools?, back?, children })`. The workout keeps its old layout and place until plan 2; only its Lift and Rest fields get the class `dark` (graphite, light text), the sheet under them stays light.

- [ ] **Step 1: Failing tests:** four items in this order in both menus, the current one has `aria-current="page"` and the filled icon; Rehab and Agents are not listed, their addresses show the not-ready page; Settings is in the sidebar and a "Settings" icon button on phone Today; the demo line has "Leave the demo", which signs out; a skip link is the first focus stop.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement to spec §2.3. Use `env(safe-area-inset-*)`. The grid uses 1100 and 900 px.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(web): new menu and page frame`.

---

### Task 8: Account, setup, settings and exercise screens

**Files:** Modify `features/auth/*.tsx`, `features/settings/*.tsx`, `features/exercises/*.tsx`, `features/privacy/PrivacyPage.tsx`. Create `styles/account.css`, `styles/exercises.css`, `components/PlainPlate.tsx` (picture `plate-880.png` copied to `src/assets/plates/`, lettering of `sign-in-desktop.jpg`; plan 2 replaces it by `Plate`).

Behaviour and routes stay. Only layout, order and controls change. Exercise detail gets the new layout without the plate beside its chart (plan 4 adds it).

- [ ] **Step 1: Failing tests**, one per picture, each asserting the order of headings and the main button: `SignIn.test` (logo, "One thing at a time.", Google, email, demo, privacy), `CheckEmail`, `Verify` expired, `Onboarding` (units, zone, pain, terms; Continue disabled until terms), `SettingsScreen` (group headings Training, Weight steps, Time predictions, Health data, Your data, Account), `DeleteAccount` sheet (button enabled only when the email matches), `ExerciseList` (search, muscle filter, rows), `ExerciseDetail`, `CustomExerciseForm`. Existing tests keep passing with the new labels.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement screen by screen against its picture. Exercise rows use the library photo in the style of spec §2.7, cropped at the centre.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(web): account, settings and exercise screens in the new look`.

---

### Task 9: Today offers the waiting workout, and the whole app is checked

**Files:** Modify `features/today/TodayScreen.tsx` (+ test). Create `offline/upgrade.ts` (+ test): `readToday(kept: unknown): Today` fills what an older version did not keep (`week: []`, `next: null`, `done_this_week: 0`); plan 2 adds the other stores. Create `features/today/weekLine.ts` (+ test), `features/today/OtherDaySheet.tsx` (+ test), `frontend/e2e/{look,today}.spec.ts`. Modify existing e2e specs for new labels, `docs/images/lift-screen.png` stays until plan 2.

**Interfaces, produces:** `weekLine(t: TFunction, today: Today, locale: string): string | null`.

- [ ] **Step 1: Failing unit tests.** `weekLine`: A done, C on Friday: "Day A done. Day C is Friday."; two done: "Day A and Day B done."; waiting offered: "Day C is Friday.", with "Ready when you are." opening the subtitle instead (per the pictures, spec §11); rotation with 2 done: "2 workouts this week"; nothing to say: null. Today: with a waiting workout the title is its name and the button "Start workout"; nothing offered: "Next is Day C" with a secondary "Start it now"; session in progress: "Resume". Other day: states "Today", "Friday", "Waiting", "Done on Monday. Do it again"; choosing one starts it.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement in the new look with today's content (full Today comes in plan 3).
- [ ] **Step 4: Browser tests.** `today.spec.ts`: new account with the sample plan, pick another day, start it. `look.spec.ts` at 1440 × 900, 390 × 844 and 375 × 667: sign-in, setup, Today, the old Lift, Rest and sets sheet (contrast above all), plans, progress, exercises, one exercise, create exercise, settings, delete account, not found: zero axe violations, no sideways scroll; again with the root font size at 200%: no text clipped (`scrollWidth <= clientWidth` for every button and heading). `offline.spec.ts` adds: an old cache name plus unsent sets in IndexedDB, load the new build, the sets are sent. And a kept `today` answer without `week`, `next` and `done_this_week`, read offline by the new build: Today opens.
- [ ] **Step 5:** Run `make check` and `make e2e`. Take a picture of each screen in the table at the picture's size, compare side by side, fix differences in spacing, size, colour, copy and order. Put both sets in the pull request text as a table.
- [ ] **Step 6:** Privacy audit, commit `feat(today): the waiting workout in the new look`, ask the owner before opening the pull request.

## Every rule and screen has a test

| Rule or screen | Test |
|---|---|
| Waits from the day after until Sunday ends; own day first; oldest first; early counts | Task 3 table |
| Only days since following the plan; start day counts | `test_started_midweek`, `test_start_day_counts` |
| Follow date set once, reset on return | `test_activate_stamps_the_day_once`, `test_coming_back_to_a_plan_starts_again` |
| User's time zone, clock change, deleted workout | Task 4 |
| Plans without weekdays as before | `test_rotation_as_before` |
| Week line; Ready when you are; Other day | `weekLine.test.ts`, `OtherDaySheet.test.tsx` |
| Colours and contrast, weights, rem sizes | `tokens.test.ts` |
| Icon and logo everywhere | `index.test.ts`, `Logo.test.tsx`, `AppShell.test.tsx` |
| Buttons, steppers, switches, sheets, menus, toast | Task 6 tests |
| Menu order, no Rehab or Agents yet | `AppShell.test.tsx` |
| `sign-in-desktop`, `sign-in-phone`, `check-email-phone`, `link-expired-phone` | `SignIn.test`, `CheckEmail.test`, `Verify.test`, `look.spec` |
| `setup-desktop`, `setup-phone` | `Onboarding.test`, `look.spec` |
| `settings-desktop`, `settings-phone`, `delete-account-phone` | `SettingsScreen.test`, `DeleteAccount.test`, `look.spec` |
| `exercises-desktop`, `exercises-phone`, `create-exercise-phone` | `ExerciseList.test`, `CustomExerciseForm.test`, `look.spec` |
| `exercise-desktop`, `exercise-phone` (without the plate) | `ExerciseDetail.test`, `look.spec` |
| `today-other-day-phone` | `OtherDaySheet.test`, `today.spec` |
| Privacy text, "Signing you in", loading, demo line | `PrivacyPage.test`, `Verify.test`, `AppShell.test` (loading state) |
| Axe, small phone, 200% text | `look.spec` |
