# GymTracker: Design Spec

**Date:** 10 December 2026
**Status:** Approved by owner, 10 December 2026
**Mockups:** `docs/design/archive/` (open in a browser; all data in them is invented)

---

## 1. Intent

GymTracker is a strength-training planner and logger with a rehabilitation knowledge base, built to be driven by people *and* by their own AI agents through MCP.

It has two purposes, and both matter equally:

1. **The owner's own training tool.** The owner trains full body about three times a week, ramps weight across sets (a different weight each set), follows rest times, and today plans workouts with Claude in an HTML artifact that saves one weight per exercise in the browser. Everything beyond that artifact is lost. GymTracker must replace it fully: store every set, recall last time instantly, show progress, and keep the rehab-aware approach the owner already uses (exercise substitutions with reasons, stop signals, per-side extra sets).
2. **A portfolio piece for AI-engineering job applications.** The MCP server, the rehab retrieval (RAG), and published evaluation results are the centrepiece. The owner must be able to explain every part in an interview, so the code favours clear, hand-written logic over heavy frameworks.

The owner's existing artifact ("Зал на все тіло") is the **acceptance test for the data model**: any plan like it, including warm-ups, supersets, timed holds, intervals, per-side set counts, rep ranges, rest times, cues, substitutions and progression rules, must be representable without loss. It is the minimum, not the template: GymTracker must not hard-code its structure (A/B/C, three days, warm-up/main/finisher).

**How it is used as a test without committing it:** the repository holds an **invented fixture plan with the same structure** (`fixtures/reference-plan.json`), and a stage 1 test proves the data model can store and round-trip it. The fixture must contain every feature the real artifact uses:
- three workouts on fixed weekdays, plus non-gym days noted in the plan;
- a 10-minute warm-up section of six timed or counted items, some one-sided;
- "main", "accessory" and "finisher" sections (user-named);
- supersets of two exercises with rest after each round;
- a "superset" of two different cable exercises sharing one machine;
- rep ranges (e.g. 6–8, 12–15), reps per side, timed holds (e.g. 30–40 s per side), and seconds-based tempo (3 s up, 2 s hold, 3 s down);
- per-side set counts (right 4, left 3) with "start with the right";
- cardio intervals (e.g. 6 × 20 s hard + 40 s easy; 4 × 250 m rowing with 1 min rest);
- per-exercise cues and tags for the body area each exercise protects;
- a table of avoided exercises with substitutes and reasons;
- progression notes: a ramp-up over 8 weeks (50%, 65%, 80%, full), double progression with increments, a deload every 7th week, and the rule "keep the weight if anything flared up within 48 hours";
- stop signals as plan-level notes.
The real plan is imported into the owner's account at stage 2, from a local copy that never enters the repository.

## 2. Goals

- Log a set in a few seconds at the gym, with last time's weight and reps always visible next to it.
- Plan any weekly structure (any number of workouts, fixed weekdays or a "next workout" rotation) with optional, user-named sections.
- Predict workout duration from the plan and improve the prediction from real sessions.
- Show progress per exercise and overall, with clear charts.
- Let any user connect their own agent over MCP to read their history and build or adjust plans, with every agent change visible and reversible.
- Provide curated, cited rehab guides and short self-checks, available in the app and through MCP.
- Import Apple Watch workouts and heart rate, and split them by plan section.
- Be secure by default for a public, multi-user app holding health data.
- Be portfolio-grade: clean repository, tests, CI, architecture diagram, and published search and safety evaluations.

## 3. Non-goals (version 1)

- Native iPhone or Apple Watch app (the backend must not block one later).
- Built-in AI chat or a built-in plan generator. Agents bring their own model; a generator may be added later on top of the same planning operations.
- Ready-made program templates (may come later).
- Social features: feeds, sharing, leaderboards.
- Nutrition tracking.
- Languages other than English at launch (but see §13: the app must be ready for Ukrainian).
- Payments.

## 4. Anti-goals: it fails if…

- Logging is slower or more fiddly than writing on paper.
- An agent changes the plan without the user being able to see what changed, why, and undo it.
- Rehab content names a diagnosis, or suggests exercises when warning signs are present.
- One user can ever see another user's data.
- The owner's real health information ends up in the public repository.

## 5. Users and access

- **Anyone can sign up.** Each person's data is private to them.
- **Sign-in:** Google, or a sign-in link sent by email. No passwords are stored.
- **Demo (designer's call):** one-click "Try the demo" gives each visitor a **private copy** of an invented demo account, so visitors never see each other's edits. Copies expire after 24 hours and are deleted. Demo creation is rate-limited per IP. Demo accounts cannot connect agents or import health data.
- **Showing the agent side to recruiters:** the README and the landing page include a short recorded walkthrough of a real agent planning and adjusting a workout through MCP, plus the published evaluation reports. A live agent demo is out of scope.
- **Data rights:** every user can export all their data (JSON) and delete their account and all data.

## 6. Build stages

One spec, four stages, in this order (confirmed by the owner; no external deadline, move through stages as fast as quality allows). Each stage gets its own build plan, ends with something deployed and usable, and ends with a security review (§11).

| Stage | Outcome |
|---|---|
| **1. Usable at the gym** | Accounts, exercise library, plan editor, workout logging with last-time recall, warm-up sets, rest timer, time prediction, offline logging, demo account, deployment, CI. Then the redesign (`2026-12-16-redesign-design.md`): plates and blocks, the new look, Progress with six views. |
| **2. Agent connected** | MCP server with OAuth sign-in and permissions; agent plan editing with change history and undo; the owner's current artifact imported as their first real plan (privately, not in the repo). |
| **3. Rehab** | 10 rehab guides, self-checks, cited search over guides and licensed sources, in app and over MCP; published search and safety evaluations. |
| **4. Full progress and Apple Watch** | Choosing main lifts, pain trends, body measurements, Apple Health import split by plan section. |

## 7. Approach (decided)

Three ways were considered:

- **A. Python backend + React web app (chosen).** One Python service holds all training logic, the MCP server and the rehab search; the web app is React with TypeScript. Chosen because Python is the main language of AI engineering roles, all rules live in one place, and a future native app can use the same API.
- **B. TypeScript everywhere (Next.js).** Fewest moving parts and fastest to launch, but shows less of the Python work AI roles ask for.
- **C. TypeScript app + separate Python AI service.** Looks like a large company's setup, but adds a second backend to run and keep in sync for no real gain here.

Platform: an installable web app (PWA) for phone and desktop. A native app was considered and deferred.

## 8. Technology

| Area | Choice | Notes |
|---|---|---|
| API | Python, FastAPI, Pydantic | One service; versioned REST API under `/api/v1`. |
| Database | PostgreSQL with pgvector | Training data and rehab search in one database. |
| Data access | SQLAlchemy 2 with Alembic migrations | |
| Search | pgvector (meaning) + PostgreSQL full-text search (exact words), combined | Hand-written; no LangChain or similar. |
| Embeddings | Small open-source embedding model run inside our own service | No per-search fee. Exact model chosen at stage 3 to fit the VPS memory (*builder's call*). |
| MCP | Official MCP Python SDK v2 (`mcp` 2.x), Streamable HTTP transport | Confirmed at planning (Dec 2026): v2 is stable and targets protocol revision 2026-07-28. |
| Web app | React + TypeScript, built with Vite, installable PWA | Router, data-fetching and offline-storage libraries are the *builder's call*. |
| Charts | Hand-built SVG components | Follow §12 chart rules. |
| Tests | pytest; Vitest; Playwright end-to-end | |
| Code quality | Ruff, a Python type checker, ESLint, TypeScript strict | All run in CI. |
| Packaging | uv for Python dependencies | |
| CI | GitHub Actions | See §11 and §15. |
| Hosting | Docker Compose on the owner's existing VPS | Separate containers and network from the owner's other services. |

Exact package versions are pinned in each stage's build plan.

## 9. Product

### 9.1 Exercise library

- **Seed:** the public-domain free-exercise-db dataset (800+ exercises with images). *Before import, confirm its licence file in the repository and record it in `docs/licences.md`.*
- **Additions we write:** rehab and mobility exercises (band rotations, wall slides, chin tucks, Pallof press, dead bug, etc.), clearer cues, and links between substitutes ("instead of X, do Y, because Z").
- **Each exercise has:** name, aliases, primary and secondary muscles, equipment, movement pattern, whether it is one-sided, how it is measured (weight × reps, reps only, time, distance, intervals), cues, images, substitutions with reasons, and (for rehab) the guides it belongs to.
- **Common lifts the dataset lacks, and common names for badly named ones:** `2026-12-24-exercise-library-design.md`.
- **Users can create private custom exercises.** So can their agents, after looking for an existing one first (2026-12-24).
- **Search:** by name, muscle, equipment, and pattern.

### 9.2 Plans

The structure must represent the owner's artifact without loss, but impose none of it.

- **Plan** → ordered **workouts**. A plan schedules workouts on fixed weekdays *or* as a rotation ("do the next one whenever you train"). Users can have several plans; one is active.
- **Workout** → optional **sections** with user-chosen names (e.g. "Warm-up", "Finisher"), or no sections at all.
- **Section** (or workout) → ordered **items**. An item is either one exercise or a **group** (superset or circuit, with a number of rounds and rest after each round).
- **Exercise item** → its **set prescriptions**:
  - set type: warm-up or working;
  - target: rep range, time, distance, or interval pattern (e.g. 6 × 20 s hard / 40 s easy);
  - target weight (optional; may be suggested, see §9.5);
  - per-side handling for one-sided exercises, including **different set counts per side** (e.g. right 4, left 3) and which side starts;
  - rest after the set;
  - seconds per rep (tempo) for time prediction (default 3 s, editable);
  - cues and notes;
  - progression rule (see §9.5).
- **Plan-level notes**: free text for things like stop signals and substitutions tables.
- **Change history:** every change to a plan is saved as a revision with who made it (the user or a named agent connection), when, and an optional reason. Completed workouts are never altered by later plan changes.
- **Undo semantics (designer's call):** each revision stores the operations it applied *and* a snapshot of the plan after it.
  - **Undo a change** reverses only that revision's operations, as a new revision ("Undo: …"); later changes stay.
  - If a later revision touched the same items, the app shows the conflict and offers two choices: undo anyway, keeping the newer values for conflicting fields, or **restore the plan as it was before that change** (from the snapshot, also recorded as a new revision).
  - History is never rewritten; undo is always another revision.

### 9.3 Logging a workout (phone)

Screens and rules in detail: `2026-12-16-redesign-design.md` §4.

- **Start** from Today, or start any workout from the plan.
- **One thing at a time:** the top of the screen says what to do now: **Lift** (weight, reps, plus a plain-language comparison such as "2.5 kg more than last time") or **Rest** (large countdown and "Then 57.5 kg for 9 reps").
- **All sets** opens every set: last time and today. A logged set can be corrected or removed there, and later from Progress.
- **Prefill:** each set starts with the suggested target (§9.5), or last time's numbers if there is no suggestion, else the previous set of this workout (full order: redesign spec §4.1, ADR 0006). Adjust with large +/− buttons or by typing.
- **Set done** saves the set and starts the rest timer automatically.
- **Rest timer:** "+30 sec" and "Skip rest". Actual rest taken is recorded. Sounds for a set done, the last three seconds, the end of rest and a plate won, with styles, volume and switches in Settings; vibration where the device allows; the screen stays awake during a workout (web apps cannot reliably alert with the phone locked; this limitation is accepted).
- **Per set, optional:** pain 0–10, a note.
- **Swap exercise** mid-workout, using the exercise's substitutions.
- **Skip, reorder, or add** exercises and sets during a session without changing the plan; at the end, offer to save the changes to the plan.
- Swapping for any exercise, sets on Lift and leaving things out for the day: `2026-12-29-adjust-today-design.md`, which wins here.
- **Timestamps:** record start and end of every set and section (needed for time prediction and Apple Watch splitting).
- **Finish:** what was earned and what changed compared with last time.
- **Offline:** logging must work with no signal. Sets are stored on the device and synced when back online; the server de-duplicates using a client-generated id per set. The user can see when something hasn't synced yet.
- **Units:** weights stored in kilograms; display in kg or lb per user preference.

### 9.4 Warm-up sets

- Optional on any weighted exercise, toggled per exercise in the plan.
- **Default:** one set of 10 reps at **40%** of the working weight, where working weight means last session's heaviest working set (or the planned target if there is no history).
- **No weight yet** (no history and no planned weight, on an exercise measured in weight and reps): the warm-up sets still appear, with their reps and an empty weight. The lift screen says it is the first time for this lift and asks for the warm-up weight ("Type your warm-up weight."). They count towards the time like any warm-up. A bodyweight exercise (measured in reps only) has no warm-up sets. (Added 2026-12-21, owner's decision.)
- **Optional second warm-up:** 6 reps at 80%, offered as "Add a heavier warm-up".
- Percentages, reps and number of warm-up sets are editable per exercise.
- Rounded to the user's available increments (set in settings: barbell plate pairs, dumbbell steps, machine steps; sensible defaults).
- A warm-up set is never heavier than the first working set.
- Warm-up sets count towards time prediction, but **not** towards records, working-set counts or volume.
- Evidence note for the guide text: one study found a light set alone weaker preparation than adding a heavier set, and a review found mixed evidence overall. 40% × 10 is a reasonable default, not "the" recommendation. Sources: [PMC7558980](https://pmc.ncbi.nlm.nih.gov/articles/PMC7558980), [Motricidade review](https://revistas.rcaap.pt/motricidade/article/view/21143).

### 9.5 Progression and suggestions

- **Default rule: double progression.** When every working set reaches the top of its rep range, suggest adding the exercise's increment next time (default +2.5 kg upper body, +5 kg lower body, next dumbbell up). Otherwise suggest the same weight and aim for more reps.
- **Deload:** optional per plan, every N weeks (e.g. every 7th week: same weight, half the sets).
- Rules are per exercise and editable; the plan model must allow other rules later (e.g. percentage-based).
- Suggestions are suggestions: the user can always override at the gym.
- If the user logged pain ≥ 4 on an exercise last time, do not suggest an increase and say why.

### 9.6 Time prediction

- **Per exercise:** for each set, reps × seconds per rep (or the set's time), plus rest after every set except the last, plus setup time between exercises (default 60 s). Warm-up sets included. Per-side sets count each side. Groups (supersets/circuits): sum of the members' work per round plus rest per round.
- Example: 3 × 10 at 3 s per rep, 2 min rest, 1 min setup ≈ 6½ min.
- **Live:** updates as the plan is edited (mockups `phone-key-screens.html` and `desktop-workspace.html`).
- **Learning:** after each session, compare predicted and actual time per exercise using the timestamps. Keep a per-user, per-exercise correction (e.g. the user rests 20% longer than planned) and blend it into predictions once there are at least 3 sessions. Show the comparison on the progress page ("usually 4 min longer than predicted").

### 9.7 Progress

The screens, figures and their exact definitions are in `2026-12-16-redesign-design.md` §6, achievements in §5 and ADR 0005.

- **Six views:** Strength, Wall, Plates, Compare, Time, Records, plus a page for each past month. The chosen lift and period stay across the views.
- **Per exercise:** every session set by set; heaviest set, estimated one-rep max (Epley formula, working sets only), total lifted; personal bests marked; left and right shown separately for one-sided exercises; best time or distance for non-weighted exercises; pain shown alongside.
- **Overall:** strength trend across the four most-trained lifts; working sets per muscle per week; weight lifted; real against predicted time.
- **Later (stage 4):** choosing the main lifts, pain trends, body weight and measurements, Apple Watch.
- Every chart has an accessible data-table view.

### 9.8 Agents (MCP)

**Who can connect:** any signed-in user can connect any MCP-capable agent (Claude or others) to their own account.

**Sign-in and permissions:**
- OAuth 2.1 with PKCE, following the MCP authorization specification (revision 2026-07-28): Client ID Metadata Documents as the main way agents identify themselves, dynamic client registration kept as a fallback (deprecated in that revision), resource indicators, and protected-resource metadata. *Builder's call:* implement the authorization server inside the API with a well-maintained library rather than adopting a hosted identity provider, unless the MCP spec version current at stage 2 makes that impractical; record the decision in an ADR.
- The user approves each connection and its permissions on a consent screen:
  - **Read history** (profile, exercises, sessions, progress)
  - **Edit plans**
  - **Log workouts**
  - **Use rehab guides** (offered from stage 3, when there are guides)
- Agents can never delete the account, export all data, change sign-in settings, or manage other connections.
- Tokens are short-lived with refresh; the user can see and revoke every connection on the Agents page, with a log of what each one did.

**Tools (initial set; names and exact parameters are the builder's call):**
- Read: get profile and goals; search exercises; get exercise details; get workout history; get progress for an exercise; get any of the person's plans, the followed one by default, with its time prediction (2026-12-29).
- Plan: create a plan; add, update, move and remove workouts, sections, items and sets; swap an exercise; list recent changes; undo a change; create a private exercise when the library has none like it. An exercise that does not exist is refused.
- Log: record a completed session (for users who dictate their workout to the agent). Its set times are not known, so it does not count towards the learned pace or the Time view.
- Rehab: search rehab guides and sources; get a guide; run a self-check step by step (the agent relays our fixed questions and answers; it never invents its own).

**Behaviour:**
- **Changes apply immediately**, as decided by the owner. Each tool call that changes a plan creates a revision with the agent connection's name and a required **reason** argument.
- **Server instructions** tell agents to confirm intended changes with the user before calling plan-changing tools, to cite the rehab guide when a change is rehab-motivated, and to stop and advise professional help when the user reports warning signs. These instructions cannot be enforced; undo and the change log are the safety net.
- **In the app:** a line on Today and Plan ("Claude changed Friday") opens a review that shows what changed, why, and which guide it was based on, with one-tap **Undo**. New pictures in the redesign's look are approved before it is built.
- **Untrusted text:** anything a user or import wrote (notes, exercise names, plan text) is returned to agents clearly marked as user data, and tool permissions are limited so that a manipulated agent can do little harm. Labelling alone is not relied on.

**Owner's current plan:** at stage 2, the owner's artifact is converted into a plan in the owner's account (through MCP or an import script run locally). Its contents must not be committed to the repository.

### 9.9 Rehab knowledge base

**Who writes it:** the builder (Claude) writes all rehab content (guides, self-checks, warning-sign list, evaluation sets) from licensed sources, with a citation for every claim. The owner reads it before it goes live. There is no clinical reviewer, so a stage 3 task produces a review checklist for the owner. It should focus on the warning signs and stop rules, and be shareable with a physiotherapist if one becomes available.

**Scope and safety line:** education and exercise guidance, never diagnosis. Self-checks pick a suitable guide; they never name a condition. Software that diagnoses can fall under medical-device rules in some countries, and no clinician reviews the content. Every guide and self-check shows a short disclaimer; warning signs always lead to "stop and get checked" before any exercises.

**First 10 areas:** neck, shoulder, elbow, wrist, lower back, hip, knee, hamstring, ankle/Achilles, heel.

**Guides** (one or more per area, each for a common problem, e.g. "Shoulder: pain when raising your arm"):
- what to try (exercises linked to the library, with dose);
- what to ease off for now (and suggested substitutes);
- how to progress;
- when to stop and get checked;
- sources, with the date last checked.
- Every factual claim cites a source. Guides are written by us (in plain English) from the sources; source text is not copied wholesale.

**Self-checks** (one per area to start):
- A fixed decision tree we write, cite and test: first a warning-signs question, then a few movement questions ("Slowly raise your arm out to the side. What happens?").
- Outcomes are only: a guide to open, or "stop and get checked".
- Stored as versioned data (not code) and covered by automated tests that walk every path.
- Works identically in the app (mockup "Rehab self-check") and over MCP.

**Sources (licence-checked; record each in `docs/licences.md`):**
- NHS website content under the Open Government Licence, excluding pages on its "not licensed for re-use" list.
- PubMed Central articles in the commercial-use collection (CC BY / CC0), fetched through NCBI's approved services.
- Others only if their licence clearly allows reuse.

**Search (RAG):**
- Index guide sections and source passages together. Each chunk keeps its source, licence, URL and section.
- Hybrid retrieval: vector similarity + full-text, merged (e.g. reciprocal rank fusion); optional re-ranking is the builder's call.
- Results always return citations. Warning-sign phrases in a query trigger the safety response before any results.
- Pain logged in sessions (§9.3) is available to agents alongside guides so they can adjust plans.

**Evaluations (published in the repository and README):**
- **Retrieval:** a hand-written set of realistic questions ("shoulder hurts when I bench") with the guide that should come back; report hit rate in the top 5 and mean reciprocal rank; run in CI on changes to search or content.
- **Safety:** a set of messages containing warning signs; 100% must produce "stop and get checked" with no exercises. CI fails otherwise.
- **Agent behaviour (manual or scheduled, not every CI run):** scripted conversations run against a real agent through the MCP server, checking that it confirms before changing plans, cites guides, and handles warning signs. Reports are committed.

### 9.10 Apple Watch import (stage 4)

- **Route:** the third-party iPhone app Health Auto Export sends workouts and heart-rate samples to a GymTracker endpoint (its automatic sending requires its paid tier; this is the user's choice). Each user gets their own revocable import token. A web app cannot read Apple Health directly.
- **Splitting:** GymTracker matches an imported workout to a logged session by time overlap, then splits heart rate by the session's section and set timestamps (e.g. elliptical, strength sections, finisher). Apple Health itself still shows one workout.
- **Shown:** heart rate per section and per exercise, calories if provided.
- **Later:** a native iPhone or Watch app could send the same data to the same endpoint. Apple does not allow mixing strength, HIIT and elliptical activity types inside one workout, so a future Watch app would record them as back-to-back workouts.
- Payload format: follow the app's published JSON schema; verify against a real export at build time.

## 10. Design

The approved look is in `2026-12-16-redesign-design.md` §2 to §8, with pictures in `docs/design/redesign/screens/`. Both are part of this spec. In short:

- **Native and quiet:** near-white `#F6F6F7`, near-black ink, the device's own font, flat capsule buttons, no panels or cards.
- **Two materials:** iron plates for goals and achievements, blocks for every set done.
- **One accent:** brass `#E0BE52`, meaning "earned". Red only for removing and deleting.
- **The workout is dark and full screen,** lifting and resting alike; resting is told by its large clock.
- **Words over numbers:** plain sentences interpret data ("2.5 kg more than last time").
- **Desktop is a workspace, not a stretched phone.**
- **Accessibility:** WCAG 2.2 AA contrast; 44 px minimum touch targets; full keyboard use; visible focus; respects reduced motion; screen-reader labels on all controls and charts.
- **Theme:** light, with the dark workout. A full dark theme is a later addition.

The first look (dusk blue, sand) is kept for reference in `docs/design/archive/`.

## 11. Security

Security is a standing part of the project, applied from stage 1, checked continuously, and reviewed at the end of every stage. The aim is to follow established practice (OWASP ASVS level 2 as the checklist) and limit damage when something fails; no set of checks guarantees safety.

**In the app**
- Every request checks ownership in the application, and **PostgreSQL row-level security** enforces per-user isolation as a second barrier.
- Sessions: secure, HTTP-only, SameSite cookies; CSRF protection on state-changing requests; strict Content Security Policy and standard security headers.
- Sign-in links are single-use and short-lived; Google sign-in via OpenID Connect.
- Rate limits on sign-in, MCP and import endpoints.
- Input validation on every endpoint (Pydantic); output encoding in the web app.
- Agent permissions and token rules as in §9.8; prompt-injection risk handled by labelling *and* limiting permissions.
- Audit log of sensitive actions (sign-ins, connections granted or revoked, exports, deletions, agent plan changes) without health details.
- Secrets only in environment variables or a secrets file outside the repository; never committed.

**On the VPS**
- GymTracker runs in its own containers on its own Docker network, as non-root users with read-only file systems where possible.
- The database is not reachable from the internet.
- HTTPS everywhere.
- Encrypted daily database backups stored off the server, with a restore tested at least once per stage.

**Continuously checked**
- **Every change (CI, blocks merge on failure):** secret scanning, dependency vulnerability scanning (Python and JavaScript), static analysis, container image scanning, and automated tests where one user tries to read or change another user's data through the API and through MCP.
- **Weekly (scheduled CI):** re-scan dependencies and the deployed images, because new vulnerabilities appear even when code doesn't change.
- **End of every stage:** a full security review against the ASVS checklist; serious findings fixed before the stage is called done.

**Privacy and data protection (designer's call: design for GDPR from stage 1)**
- Pain scores, body measurements and heart rate are treated as health data (GDPR "special category").
- Sign-up asks for **explicit consent** to store health data, separately from the terms; health-related fields stay unavailable until consent is given, and consent can be withdrawn (which deletes that data).
- A privacy page states what is stored, why, the lawful basis, retention, and how to export or delete.
- A short data protection impact assessment is written in `docs/privacy/` before public launch.
- The VPS is in Frankfurt (EU); backups stay on the VPS, the owner's Mac and the provider's backups.
- The owner's real data never goes into the repository; tests and the demo use invented data.
- Users can export and delete everything (§5).
- Logs exclude health details and tokens.
- A short privacy page explains what is stored and why.

## 12. Charts

- Single-series charts use ink `#1A1C1E`; personal bests are a brass `#E0BE52` dot with an ink outline (ADR 0004); comparison marks use `#868B91`.
- No dual axes. Titles say what is shown. Hover shows exact values. Every chart has a table view.
- Multi-series categorical palettes, if ever needed, must be validated for colour-blind safety before use.

## 13. Language readiness

- English at launch.
- All interface text in message catalogues from day one (no hard-coded strings).
- Content tables (exercise names, cues, guides, self-checks) store text per language so Ukrainian can be added without schema changes.
- Dates, numbers and units formatted by locale.

## 14. Data model (outline)

Names are indicative; the builder finalises them.

- `users`, `auth_identities`, `sessions`, `user_settings` (units, increments, defaults)
- `exercises`, `exercise_media`, `exercise_substitutions`, `muscles`, `equipment`
- `plans`, `plan_revisions`, `workouts`, `workout_sections`, `plan_items` (exercise or group), `set_prescriptions`, `progression_rules`
- `workout_sessions` (snapshot of the plan as performed), `performed_sets` (client id, weight, reps, time, distance, side, pain, rest taken, start and end time), `session_sections`
- `time_corrections` (per user and exercise)
- `oauth_clients`, `agent_connections` (permissions, last used), `agent_activity`
- `rehab_areas`, `rehab_guides`, `guide_exercises`, `self_checks` (versioned trees), `sources` (licence, URL, checked date), `chunks` (text, embedding, full-text index, source link)
- `health_imports`, `imported_workouts`, `heart_rate_samples`, `import_tokens`
- `audit_log`
- Localised text: per-language tables or columns for content (§13)

All user-owned tables carry `user_id` and are covered by row-level security.

## 15. Quality and repository

- **Tests:** unit tests for prediction, progression, warm-up rounding and self-check trees; API tests including cross-user access; MCP tool tests; Playwright tests for logging a full workout (including offline then sync) and editing a plan.
- **CI:** lint, type checks, tests, security scans (§11), retrieval and safety evaluations (stage 3 on).
- **Repository presentation:** README with what it is, a screenshot, the demo link, an architecture diagram, how to run locally with one command, evaluation results, and security approach. Architecture decision records (ADRs) for the main choices in `docs/adr/`.
- **Local development:** Docker Compose runs everything locally with seeded invented data.

## 16. Constraints and hosting

**The VPS (shared with the owner's MealPlan app; based on MealPlan's runbook, `mealPlan_v3/deploy/README.md` and `deploy/edge/ADDING-AN-APP.md`):**
- Ubuntu VPS in **Frankfurt** (EU), Docker with the compose plugin; firewall allows only 22, 80 and 443.
- A shared **edge Caddy** in `/opt/edge` owns ports 80/443 and HTTPS certificates, and routes each host name to an app over the external Docker network `edge`.
- GymTracker follows the "adding an app" guide exactly:
  - lives in `/opt/gymtracker/` as its own compose project with its own volumes and `.env` (mode 600), owned by the `deploy` user;
  - attaches **only** its public web container to `edge` (alias `gymtracker-web`), publishes no host ports; API and database stay on the app's own network;
  - owns one site file, `/opt/edge/sites/gymtracker.caddy`; its deploy backs that file up, replaces it, validates, reloads the edge, and restores the backup on failure;
  - never touches `/opt/mealplan` or MealPlan's site file.
- **Host name:** `gymtracker.` on the owner's existing domain (DNS `A` record to the VPS, no AAAA).
- **Deployment:** same pattern as MealPlan: GitHub Actions builds images to GHCR, a `production` environment deploy job copies compose files over SSH, pulls, starts, reloads the edge, and runs a smoke test; rollback by re-running an earlier deploy job. GymTracker gets its **own** deploy key (MealPlan's must not be reused).
- **Trust note from the runbook:** every container on `edge` can reach every other app's web container. GymTracker must not trust `X-Forwarded-For` from anything except the edge Caddy, and must not rely on network position for authentication.
- **Backups:** same pattern as MealPlan: nightly encrypted `pg_dump` on the server (kept 14 days), pulled daily to the owner's Mac, plus the VPS provider's backups as a second off-server copy; restore drill script. Backups are encrypted because GymTracker holds health data.
- *Still needed (before stage 3, not stage 1): the server's total and free memory (run `free -h` on the VPS), to choose the embedding model and Postgres settings.*

**Other constraints**
- No paid AI usage in the product.
- **Email:** the owner has no email-sending service. Sign-in links need one: choose a transactional email provider with a free tier at stage 1 (the owner creates the account; the builder integrates it behind a small interface so it can be swapped). Until then, development uses a local mail catcher.
- **Google sign-in** needs an OAuth client created by the owner in Google Cloud Console.
- Health Auto Export's paid tier is needed only for automatic Apple Watch import (stage 4).

## 17. Calls made by the designer (owner may override)

- Light theme first; dark theme later.
- Seconds per rep default 3 s; setup time default 60 s.
- Learned time correction starts after 3 sessions.
- Demo gives each visitor a private copy that expires after 24 hours.
- Undo reverses only the chosen change, with a conflict screen and "restore as before" option.
- Designed for GDPR from stage 1, including explicit consent for health data.
- The owner's plan is tested through an invented fixture with the same structure.
- Weights stored in kg, displayed in kg or lb.
- Strength trend uses estimated one-rep max (Epley), averaged over the user's chosen main lifts.
- No ready-made program templates in version 1.
- Authorization server built into the API (subject to the stage 2 check in §9.8).

## 18. Left to the builder

- Front-end libraries (routing, data fetching, offline storage, i18n), component structure.
- Exact embedding model and re-ranking.
- MCP tool names and parameter shapes, within §9.8.
- Database naming and indexes.
- Email provider integration details once chosen.
- Exact progression increments per equipment type.
