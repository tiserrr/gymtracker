# Stage 4 "Full progress and Apple Watch": Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the progress experience: the overall dashboard, the desktop progress workspace, pain trends and body measurements. Import Apple Watch workouts and heart rate through Health Auto Export, split by the sections of the logged session.

**Architecture:**
- **Progress maths is pure Python** over stage 1's `performed_sets`, served by new progress endpoints and drawn with the stage 1 hand-built SVG chart kit, extended with sparkline and heatmap components.
- **Apple Health data arrives at a token-authenticated import endpoint.** It is parsed from Health Auto Export's documented JSON (workout format Version 2), stored minimally (no GPS routes), matched to logged sessions by time overlap, and split by each section's set timestamps.

**Tech Stack:** Stage 1–3 stack. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-10-gymtracker-design.md`. Stage 4 is spec §6 row 4. Read spec §9.7 (progress), §9.10 (Apple Watch), §12 (charts), §11 (health data and consent) and the Progress tab of `docs/design/archive/desktop-workspace.html`.

**Depends on:** stages 1–3 merged. It uses `performed_sets`, `workout_sessions` (with `section_id` per set and timestamps), `epley`, `predict_workout`, `time_corrections`, the stage 1 `LineChart`/`ChartTable`, `require_health_consent`, `forbid_demo`, `register_exporter`, the consent-withdraw hooks, `new_token`, `RateLimiter`, the MCP `get_workout_history` tool and `test_tool_inventory`.

> **Changed on 2026-12-16.** The redesign moved most progress work into stage 1. Built there, so not here: strength trend (with the definition in `2026-12-16-redesign-design.md` §6, which replaces the one below), sets per muscle, time accuracy, the desktop progress workspace, and the chart kit. Left of Tasks 1, 3 and 4: choosing the main lifts, the pain and body charts on the redesign's chart components, and their screens. Tasks 2 and 5 to 8 are unchanged, except that every colour comes from the new tokens (spec §12): no `--bar`, sand or blue ramp. Migrations start at the next free number. Rewrite Tasks 1, 3 and 4 to this scope before starting stage 4.

## Repository

- GitHub `tiserrr/gymtracker`. Branch `stage-4` from `main`, pull request to `main`.

## Global Constraints

- Charts (spec §12):
  - Single-series charts use `--bar` `#4a6f92`, and personal records use sand `#d9c8b0`.
  - The heatmap uses one blue ramp from light to dark.
  - No dual axes. Titles say what is shown. Hover gives exact values, and every chart has a table view.
  - Follow the dataviz skill and run its palette validator on any new ramp.
- Heart rate and body measurements are health data. They need health consent, are deleted on consent withdrawal, and are included in export and account deletion (spec §11).
- The Apple import stores no GPS route, location or step data, only what spec §9.10 shows: workout type, start, end, duration, active energy and heart rate samples.
- Import tokens are per user, shown once, stored as SHA-256, revocable, and valid only for the import endpoint. Demo accounts cannot create them (spec §5).
- Health Auto Export JSON, workout format **Version 2** ("Recommended"): dates look like `yyyy-MM-dd HH:mm:ss Z`, heart rate per workout is `heartRateData: [{date, Min, Avg, Max, units, source}]`, and energy is `activeEnergyBurned: {qty, units}`. Version 1 (legacy) is accepted only where noted.
- Strength trend = the average % change in estimated one-rep max (Epley, working sets) over the user's main lifts. The default is the four most-trained exercises (spec §9.7, §17).
- All stage 1–3 Global Constraints still apply.

## Review Focus

1. **The same Apple workout sent again or in batches.** Batch Requests split one export over several POSTs, and automations resend overlapping periods. The import is idempotent by the workout `id`, or for Version 1 by a hash of `name|start|end`. Heart-rate samples are deduplicated by `(workout, date)`. Tests: Task 5.
2. **Time zones in exports.** Timestamps carry offsets (`-0800`), so a phone in another zone or a daylight-saving change must still match the session correctly. Everything is converted to UTC on parse. Tests: Task 5.
3. **Several Apple workouts for one session, or one that matches nothing.** Elliptical, then strength, then a HIIT finisher come as three Apple workouts for one GymTracker session. All must attach. An Apple workout with no session nearby is kept unmatched and shown as "Not linked to a logged workout", never forced onto the wrong one. Tests: Task 6.
4. **A huge or hostile payload.** A year of data, deeply nested JSON or wrong types must be refused cleanly with a size or validation error, without memory blow-up or partial writes. Tests: Task 5.
5. **Strength trend with too little data.** A new user, or a lift trained once, gets "Not enough sessions yet" rather than a misleading +200%. A trend needs ≥ 3 sessions in each comparison window. Tests: Task 1.

---

### Task 1: Overall progress maths and API

**Files:**
- Create: `backend/src/gymtracker/progress/overview.py`, `backend/src/gymtracker/progress/trend.py`
- Modify: `backend/src/gymtracker/progress/routes.py`, `backend/src/gymtracker/users/settings_routes.py` (`main_lifts: list[str] | None`)
- Test: `backend/tests/progress/test_trend.py`, `test_overview.py`

**Interfaces:**
- `strength_trend(points_by_lift: Mapping[str, list[E1rmPoint]], *, window_weeks: int = 8, today: date) -> Trend(value_pct: float | None, per_lift: dict[str, float | None], reason: Literal["ok","not_enough_data"])`.
  - Per lift: the median e1RM of the last `window_weeks` against the median of the previous `window_weeks`.
  - A lift is excluded if either window has fewer than 3 sessions, and the result is None if every lift is excluded.
- `default_main_lifts(db, user, n=4) -> list[str]`: the most working sets over the last 12 weeks among `weight_reps` exercises.
- `weekly_sets_by_muscle_actual(db, user, weeks: int) -> list[{week_start, muscle, sets: float}]`: working sets performed, primary 1 and secondary 0.5 (same rule as stage 1's plan volume).
- `predicted_vs_actual(db, user, weeks) -> list[{session_id, date, predicted_s, actual_s}]` and `typical_overrun_s` (median of actual − predicted, last 10 sessions).
- `GET /api/v1/progress/dashboard?weeks=8|12|26|52` → `{kpis: {workouts_done, workouts_planned, strength_trend_pct, weekly_sets_avg, typical_overrun_s}, lifts: [{slug, name, latest_e1rm, change_pct, sparkline: [number]}], sets_by_muscle: [...], time: [...], recent_sessions: [...]}`. Units are converted client-side.

- [ ] **Step 1: Write failing tests:**
  - `test_trend_median_windows`: an exact value with hand-made points (old median 100, new median 110 gives 10.0).
  - `test_trend_not_enough_data` (Review Focus 5).
  - `test_default_main_lifts_most_trained`.
  - `test_actual_sets_exclude_warmups`.
  - `test_typical_overrun_median`.
  - `test_dashboard_cross_user` (added to the cross-user suite).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(progress): strength trend, actual weekly volume, time accuracy and dashboard API`.

---

### Task 2: Pain trends and body measurements

**Files:**
- Create: `backend/src/gymtracker/progress/pain.py`, `backend/src/gymtracker/body/{models,routes}.py`, `backend/migrations/versions/0008_body_measurements.py`
- Modify: `backend/src/gymtracker/mcp_server/tools_read.py` (`get_pain_history` already exists from stage 3; add `get_body_measurements` with `history:read` + consent), `test_tool_inventory`
- Test: `backend/tests/progress/test_pain.py`, `backend/tests/test_body.py`

**Interfaces:**
- `pain_trend(db, user, *, by: Literal["exercise","area"], weeks: int) -> list[{key, points: [{week_start, max_pain, avg_pain, sessions}]}]`. Area grouping uses exercise body-area tags (`protects` and the exercise's rehab area tags). Needs consent.
- `body_measurements` table (RLS): id, user_id, measured_on date, kind (`body_weight`, `waist`, `chest`, `arm_left`, `arm_right`, `thigh_left`, `thigh_right`, `hips`, `body_fat_pct`), value numeric(6,2), unit (`kg`, `cm`, `%`), note text(≤ 200). Unique on (user, measured_on, kind).
- Routes: `GET/POST /api/v1/body/measurements`, `DELETE /api/v1/body/measurements/{id}`. Health consent is required.
- Hooks: the consent-withdraw hook deletes all measurements; exporter `body_measurements`.

- [ ] **Step 1: Write failing tests:**
  - `test_pain_trend_weekly_max_and_avg`.
  - `test_pain_by_area_groups_exercises`.
  - `test_measurements_require_consent`.
  - `test_withdraw_consent_deletes_measurements`.
  - `test_measurement_unique_per_day_kind` (upsert).
  - `test_measurements_cross_user`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(progress): pain trends and body measurements`.

---

### Task 3: Chart kit additions

**Files:**
- Create: `frontend/src/components/charts/{Sparkline.tsx,Heatmap.tsx,BarChart.tsx,KpiStrip.tsx,MeasureToggle.tsx}` (+ tests)
- Modify: `frontend/src/components/charts/LineChart.tsx` (optional second, lighter line for "planned" or "predicted", only when it is the same unit; legend for 2 series)

**Interfaces:**
- `Sparkline({values, label})`: 2 px line, no axes, `aria-label` describing the first, last and change.
- `Heatmap({rows: string[], cols: string[], cells: number[][], format, label})`:
  - A single-hue sequential ramp of 5 steps from `--soft` to `--dusk-900`, validated with the dataviz validator, with the result recorded in a comment.
  - Hover and focus tooltips, cells navigable by arrow keys, and a table view.
- `BarChart({bars: {label, value, target?}[]})`: bars at 4 px rounded data ends, a 2 px gap, and an optional target tick for "planned".
- `KpiStrip({items: {label, value, sentence}[]})`: numbers in tabular figures, each with a sentence ("2 more than last month").

- [ ] **Step 1: Write failing tests:**
  - `Heatmap renders table view with same numbers`.
  - `Heatmap arrow keys move focus`.
  - `Sparkline aria-label mentions change`.
  - `BarChart shows target tick only when given`.
  - `LineChart second series gets legend`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement; run the dataviz palette validator on the heatmap ramp.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): sparkline, heatmap, bar chart and KPI strip`.

---

### Task 4: Progress screens: desktop workspace and phone

**Files:**
- Create: `frontend/src/features/progress/{ProgressWorkspace.tsx,LiftList.tsx,MainChart.tsx,MuscleHeatmap.tsx,RecentSessions.tsx,PainTrends.tsx,BodyScreen.tsx,TimeAccuracy.tsx}`
- Modify: `frontend/src/features/progress/ProgressScreen.tsx` (phone)
- Test: `frontend/src/features/progress/*.test.tsx`, `frontend/e2e/progress-dashboard.spec.ts`

**Interfaces:**
- Desktop (≥ 1100 px) matches `desktop-workspace.html`'s Progress tab:
  - Left: `LiftList` (sparkline and % change per lift, with main lifts pinned and editable via "Choose main lifts").
  - Top: `KpiStrip` (workouts done/planned, strength trend, weekly sets, typical time vs prediction).
  - Centre: `MainChart` for the selected lift, with the `MeasureToggle` (Heaviest set / Estimated max / Total lifted), a range switch (8, 12, 26 or 52 weeks), sand record dots and a left/right switch for one-sided lifts.
  - Below: `MuscleHeatmap` (muscle × week) and `RecentSessions` (set by set, with a heart-rate column when imported, from Task 6).
- Phone: one headline sentence and one chart per view, in a vertical list: Overview (KPIs as sentences), Lifts (tap to the detail from stage 1), Muscles (heatmap with horizontal scroll and a sticky muscle column), Time, Pain (with consent), Body (with consent).
- `PainTrends`: a line per exercise or area (max pain), on a 0–10 axis, with a note linking to the rehab guide for that area.
- `BodyScreen`: add a measurement (date, kind, value), a line chart per kind, and the units follow settings (lb for body weight if the user chose lb).
- `TimeAccuracy`: bars of actual against predicted per session, with the sentence "Usually {{min}} min longer than predicted" (spec §9.6).

- [ ] **Step 1: Write failing tests:**
  - `LiftList change sign and colourless text` (text uses text colours, not series colours).
  - `MainChart toggle switches series`.
  - `PainTrends hidden without consent`.
  - `TimeAccuracy sentence`.
  - e2e: demo account, desktop viewport, all panels render with data, toggles work, axe passes, then the phone viewport with no horizontal overflow except the heatmap's own scroller.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Extend the demo generator to include body weight entries and a few pain entries so the demo shows every panel.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): desktop progress workspace and phone progress views`.

---

### Task 5: Apple Health import endpoint and parser

**Files:**
- Create: `backend/src/gymtracker/health_import/{models,parser,tokens,routes}.py`, `backend/migrations/versions/0009_health_import.py`, `backend/tests/data/hae/{v2_strength.json,v2_three_workouts.json,v2_batch_part1.json,v2_batch_part2.json,v1_legacy.json,metrics_heart_rate.json}` (invented, built from the documented schema)
- Test: `backend/tests/health_import/test_parser.py`, `test_import_api.py`

**Interfaces:**
- Tables (RLS):
  - `import_tokens`: id, user_id, token_hash, created_at, last_used_at, revoked_at, label.
  - `health_imports`: id, user_id, received_at, automation_name, workouts_count, samples_count, status, error_code.
  - `imported_workouts`: id, user_id, external_id unique per user, name, start_utc, end_utc, duration_s, active_energy_kcal, avg_hr, max_hr, session_id nullable, match_kind `auto|manual|none`.
  - `heart_rate_samples`: user_id, workout_id fk cascade, at_utc, min, avg, max, unique(workout_id, at_utc).
- `parse_hae(body: bytes) -> ParsedExport(workouts: list[ParsedWorkout], hr_metrics: list[HrPoint])`:
  - It accepts the envelope `{"data": {"workouts": [...], "metrics": [...]}}`; other keys are ignored.
  - Version 2 workouts use `id, name, start, end, duration, activeEnergyBurned.qty` (kcal), `heartRateData[].{date, Min, Avg, Max}`, and `avgHeartRate`/`maxHeartRate` when present.
  - Version 1 is detected by no `id` and `heartRateData[].qty`: the external id is a sha256 of `name|start|end`, and each sample is `min = avg = max = qty`.
  - The `heart_rate` metric (`data[].{date, Min, Avg, Max}`) is used only to fill samples for workouts that came without `heartRateData`.
  - Dates are parsed with format `%Y-%m-%d %H:%M:%S %z` and converted to UTC (Review Focus 2).
  - `route`, `location`, `stepCount` and any GPS fields are dropped before anything is stored.
  - Limits: body ≤ 10 MiB (enforced before parsing), ≤ 500 workouts, ≤ 20,000 samples per request, and JSON nesting depth ≤ 20. Violations raise `ImportError(code)` with `payload_too_large`, `too_many_items` or `invalid_payload` (Review Focus 4).
- `POST /api/v1/import/health-auto-export`:
  - `Authorization: Bearer <import token>` is the only auth (no cookie, so exempt from CSRF and listed in `PUBLIC_ROUTES` with a "token-authenticated" marker in the route inventory).
  - It records `automation-name` and `session-id` request headers if present.
  - Consent is required, otherwise 403 `health_consent_required`. Rate limit: 60 per hour per token.
  - It upserts idempotently by `(user_id, external_id)` and returns 200 `{workouts: n_new_or_updated, samples: n}`. The whole request is one transaction.
- Settings API: `POST /api/v1/import/tokens {label}` → `{token}` (shown once; `forbid_demo`, consent required). `GET /api/v1/import/tokens` (no secrets) and `DELETE /api/v1/import/tokens/{id}`. `GET /api/v1/import/history` (last 20 imports).
- Hooks: consent withdrawal deletes all imported workouts and samples and revokes the import tokens; exporter `imported_workouts` (without samples, to keep exports readable, plus a sample count).

- [ ] **Step 1: Write failing tests:**
  - `test_parse_v2_workout_fields`: exact values from `v2_strength.json`.
  - `test_parse_v1_legacy`.
  - `test_offset_converted_to_utc`: `"2026-03-29 01:30:00 +0100"` gives `2026-03-29T00:30:00Z`.
  - `test_routes_dropped` (the parsed object has no route attribute, and the stored JSON has no lat/lon).
  - `test_same_workout_twice_idempotent` (Review Focus 1).
  - `test_batches_merge` (parts 1 and 2 give one workout set, with no duplicate samples).
  - `test_too_large_rejected_before_parse`.
  - `test_deep_nesting_rejected`.
  - `test_wrong_types_rejected_no_partial_write`.
  - `test_requires_import_token_not_session`.
  - `test_revoked_token_rejected`.
  - `test_requires_consent`.
  - `test_demo_cannot_create_token`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(import): Health Auto Export endpoint with minimal, idempotent storage`.

---

### Task 6: Matching imports to sessions and splitting heart rate by section

**Files:**
- Create: `backend/src/gymtracker/health_import/{matching,split}.py`
- Modify: `backend/src/gymtracker/health_import/routes.py` (match after import; manual link and unlink), `backend/src/gymtracker/workouts/routes.py` (session detail includes `heart_rate`), `backend/src/gymtracker/mcp_server/tools_read.py` (`get_workout_history` items gain `avg_hr`/`max_hr` per section when consent)
- Test: `backend/tests/health_import/test_matching.py`, `test_split.py`

**Interfaces:**
- `match_workouts(imported: list[ImportedWorkout], sessions: list[SessionSpan]) -> dict[workout_id, session_id | None]`. `SessionSpan(id, start_utc, end_utc)` runs from the first set's `started_at` to the last set's `completed_at`, widened by 15 minutes each side, because cardio before the first logged set counts.
  - An Apple workout matches the session with which it has the largest overlap, provided the overlap is ≥ 50% of the Apple workout's duration.
  - Several Apple workouts may match one session (Review Focus 3). Otherwise the match is `None`.
  - Manual link or unlink overrides auto (`match_kind="manual"`) and is never undone by re-import.
- `split_heart_rate(samples: list[HrSample], sections: list[SectionSpan], items: list[ItemSpan]) -> HeartRateSplit{by_section: {section_id: {avg, max, minutes}}, by_item: {item_id: {avg, max}}, unassigned_minutes}`.
  - `SectionSpan`/`ItemSpan` span from the first `started_at` to the last `completed_at` of their sets, ordered.
  - Gaps between sections go to the earlier section's rest, up to 3 minutes, then to unassigned.
  - Samples from all Apple workouts matched to the session are merged and deduplicated by timestamp before splitting.
  - Averages are time-weighted by sample interval.
- `GET /api/v1/sessions/{id}` gains `heart_rate: HeartRateSplit | null`, plus `apple_workouts: [{name, start, end, active_energy_kcal}]`.
- `POST /api/v1/import/workouts/{id}/link {session_id}` and `POST /api/v1/import/workouts/{id}/unlink`. `GET /api/v1/import/unmatched`.

- [ ] **Step 1: Write failing tests:**
  - `test_three_apple_workouts_attach_to_one_session` (elliptical 07:00–07:12, strength 07:13–07:58, HIIT 07:59–08:10, session sets 07:14–07:57; Review Focus 3).
  - `test_no_overlap_stays_unmatched`.
  - `test_manual_link_survives_reimport`.
  - `test_split_by_section_exact_avg` (hand-made samples: section A at 100 bpm for 10 min, B at 140 bpm for 5 min).
  - `test_gap_assignment_rule`.
  - `test_duplicate_timestamps_across_workouts_deduped`.
  - `test_session_detail_includes_hr_only_with_consent`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(import): match Apple workouts to sessions and split heart rate by section`.

---

### Task 7: Apple Watch screens and setup guide

**Files:**
- Create: `frontend/src/features/settings/AppleWatchSection.tsx`, `frontend/src/features/workout/SessionHeartRate.tsx`, `frontend/src/features/progress/UnmatchedImports.tsx`, `docs/apple-watch.md`, `scripts/check_hae_export.py`
- Test: `frontend/src/features/**/**.test.tsx`, `frontend/e2e/apple-import.spec.ts`

**Interfaces:**
- `AppleWatchSection` (Settings), shown only with consent:
  - "Create import key", which shows the key once with a copy button and the endpoint URL.
  - Step-by-step setup for Health Auto Export: create a REST API automation, data type Workouts, format JSON, workout format **Version 2**, "Include Workout Metrics" on, batch requests on, and HTTP header key `Authorization` with value `Bearer <key>`. Its paid tier is needed for automatic sending.
  - The last import status from `/import/history`, the key list with "Revoke", and a plain note that Apple Health still shows one workout per activity and GymTracker splits them by your logged sets.
- `SessionHeartRate` (session detail and summary):
  - Per-section bars of average heart rate, with the max as a tick.
  - Per-exercise rows with avg/max.
  - A table view, and the Apple workouts listed with their names and energy.
- `UnmatchedImports`: a list of Apple workouts that aren't linked, with "Link to a workout" (pick from nearby sessions) and "Ignore".
- `scripts/check_hae_export.py PATH`: the **owner runs it locally** on a real manual export. It runs `parse_hae`, then prints counts, the date range, detected version and any fields seen that the parser ignores. It never uploads or writes anything. It exists so the documented schema is checked against a real export without committing that file.
- `docs/apple-watch.md` holds the same setup guide with screenshots taken from invented data, plus privacy notes (what is kept and dropped).

- [ ] **Step 1: Write failing tests:**
  - `key shown once then hidden`.
  - `section hidden without consent`.
  - `SessionHeartRate table matches bars`.
  - e2e: create a key and POST an invented `v2_three_workouts.json` with it through `request` in Playwright. Then the session detail shows three Apple workouts and per-section heart rate, and axe passes.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): Apple Watch import setup, heart rate by section and unmatched imports`.

---

### Task 8: Stage review, final README and going live

**Files:**
- Create: `docs/security/asvs-stage-4.md`, `docs/going-live-stage-4.md`
- Modify: `README.md` (final), `docs/architecture.md`, `docs/privacy/dpia.md` (heart rate and measurements), `deploy/Caddyfile` (import route body limit 10 MiB at the proxy too), `deploy/smoke.sh` (import endpoint returns 401 without a token)

**Interfaces:**
- Security review: the import endpoint (token handling, size limits, no CSRF exposure because no cookie is used, rate limit, and that error messages contain no payload data), body measurements and the new progress routes in the cross-user suite. Health data in logs is grepped in CI: a test sends a payload and asserts the logs contain no heart-rate values or workout names.
- The final README is a project overview fit for a recruiter:
  - a hero screenshot of the Lift screen and the desktop progress workspace (demo data);
  - a feature list per stage;
  - a 60-second agent walkthrough (from stage 2);
  - the rehab eval table (from stage 3);
  - the architecture diagram covering all parts;
  - the security and privacy approach;
  - "Run it locally in one command";
  - a "What I'd do next" section (native Watch app, Ukrainian, generator);
  - licences.
- `going-live-stage-4.md`:
  - **You:** run `scripts/check_hae_export.py` on a real manual export and report any ignored fields.
  - **You:** buy Health Auto Export's paid tier if you want automatic sending, and set up the automation.
  - **Claude:** fix the parser if the real export differs, deploy and smoke test.
  - **You:** after a week of training, confirm the sections look right.
  - Fix high findings from the ASVS review before calling stage 4 done.

- [ ] **Step 1: Write failing tests:** `test_no_health_values_in_logs` and a `smoke.sh` import check.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement and write the docs; do the review.
- [ ] **Step 4:** Run `make check && make e2e` and the local prod compose with `smoke.sh --headers`. Expected: green.
- [ ] **Step 5: Commit** `docs: stage 4 review, final README and go-live checklist`.
