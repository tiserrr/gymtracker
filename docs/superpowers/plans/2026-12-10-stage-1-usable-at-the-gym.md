# Stage 1 "Usable at the gym": Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a deployed, multi-user, installable web app. With it, a person can sign in, build a flexible weekly plan, and log a workout at the gym, offline if needed, with last time's numbers, warm-ups, a rest timer, time predictions and a basic per-exercise chart. It is secure by default and has a recruiter demo.

**Architecture:**
- One Python service (FastAPI) holds all training rules, exposes `/api/v1`, and stores data in PostgreSQL, where row-level security isolates users.
- Plans are stored as a validated JSON document per revision. They are edited through four id-addressed operations, and each operation records its own inverse, so undo and stage 2 MCP edits use the same code.
- The React + TypeScript PWA does no training maths. It formats what the API returns and keeps an offline queue of logged sets in IndexedDB.

**Tech Stack:**
- Backend: Python 3.13, uv, FastAPI, Pydantic 2, pydantic-settings, SQLAlchemy 2 (async) + psycopg 3, Alembic, Authlib, pytest + pytest-asyncio + httpx + respx, Ruff, mypy (strict).
- Frontend: Node 22, pnpm, React 19, Vite, TanStack Router + Query, i18next, idb, vite-plugin-pwa, openapi-typescript, Vitest + Testing Library, Playwright + @axe-core/playwright.
- Data and serving: PostgreSQL 17 (`pgvector/pgvector:pg17` image, so stage 3 needs no migration), Caddy 2, Docker Compose, GitHub Actions, GHCR.

**Spec:** `docs/superpowers/specs/2026-12-10-gymtracker-design.md` (approved). Stage 1 is spec §6 row 1. Read spec §1, §5, §9.1–§9.7, §10–§16 before starting any task. Visual reference: `docs/design/mockups/*.html`.

## Repository

- GitHub: `https://github.com/tiserrr/gymtracker` (public). Local clone: `/Users/support/Desktop/GymTracker`, remote `origin`, default branch `main`.
- `main` already holds the spec, mockups and this plan (commit `docs: add approved design spec, mockups and stage 1 plan`).
- Work on a branch and open a pull request to `main`. CI deploys only from `main` (Task 20).
- Images: `ghcr.io/tiserrr/gymtracker-api:<sha>` and `ghcr.io/tiserrr/gymtracker-web:<sha>`.
- The repo is public: never commit `.env`, keys, the server address, the domain or any real user data.

## Global Constraints

- The owner's real plan, data or health details never enter the repository. Tests, fixtures and demo use invented data only (spec §4, §9.8, §11).
- Every user-owned table has `user_id` and PostgreSQL row-level security with `FORCE ROW LEVEL SECURITY`. The API connects as a non-owner role `gymtracker_app` without `BYPASSRLS` (spec §11).
- Sign-in: Google or emailed sign-in link only; no passwords stored. Links are single-use and expire after 15 minutes (spec §5, §11; 15 min is the builder's call).
- Session cookie `gt_session`: `HttpOnly; Secure; SameSite=Lax; Path=/`, 30-day sliding expiry. Every non-GET `/api/v1` request needs header `X-CSRF-Token` matching the session's token.
- Weights are stored in kilograms as `NUMERIC(7,3)` and displayed in kg or lb per user setting. 1 lb = 0.45359237 kg (spec §9.3).
- Warm-up default: 1 set × 10 reps at 40% of the working weight. Optional "Add a heavier warm-up": 6 reps at 80%. Rounded to the user's increments, never heavier than the first working set. Warm-ups count only for time, never for records, working-set counts or volume (spec §9.4).
- Progression default: double progression. Increments default to +2.5 kg upper body, +5 kg lower body, next dumbbell up (+2 kg). No increase if pain ≥ 4 was logged on that exercise last time (spec §9.5).
- Time prediction defaults: 3 s per rep, 60 s setup per exercise. Learned correction applies only after ≥ 3 sessions (spec §9.6, §17).
- Rest timer buttons are exactly "+30 sec" and "Skip rest". The screen stays awake during a workout (spec §9.3).
- Demo: each visitor gets a private copy that expires after 24 hours. Demo accounts cannot connect agents or import health data (spec §5).
- Health data (pain scores) needs explicit, separate, withdrawable consent. Withdrawing deletes that data (spec §11).
- Colours: dusk field `#1c2e46`→`#4a6580`; rest field `#dfe8ec`→`#b4c9d3`; paper `#fbfcfd`; soft `#e8eef1`; mute text `#586a7b`; chart bar `#4a6f92`; accent sand `#d9c8b0`; selection `#f2ebe0` with edge `#b99f78`; warning box `#f3ebdf`. Font: Golos Text, self-hosted, tabular numbers for figures (spec §10).
- WCAG 2.2 AA; touch targets ≥ 44 px; full keyboard use; visible focus; respects `prefers-reduced-motion`; every chart has a table view (spec §10, §12).
- No hard-coded UI strings: everything goes through i18next catalogues. Content text is stored per language (spec §13).
- Logs and the audit log never contain health details or tokens (spec §11).
- No LangChain or similar frameworks. No paid AI usage (spec §8, §16).
- Hosting follows MealPlan's "adding an app" guide (spec §16): `/opt/gymtracker`, compose project `gymtracker`, only the web container on network `edge` with alias `gymtracker-web`, no host ports, own site file `/opt/edge/sites/gymtracker.caddy`, own deploy key. Never touch `/opt/mealplan`. Server address and domain live in GitHub secrets and `.env`, never in the repo.
- Every commit passes `make check`. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Duplicate, replayed or hostile sync.** Offline sync retries after a timeout, so the same sets arrive twice and edits arrive out of order. Each set must be stored once, the newest client `updated_at` must win, and a set id that already belongs to another user must be rejected, never overwritten. Tests: Task 11.
2. **Time zones and midnight.** A user training at 23:50, or in another time zone, must see the right "today" workout and get the right weekday mapping. The user's IANA `timezone` setting decides, never the server clock. Tests: Task 11.
3. **Pounds round trip.** A user in lb who enters 135 must see 135 lb again everywhere: in the stepper, in last time, and in the chart. A kg conversion must not drift to 134.9 or 135.1. Tests: Task 14.
4. **Plan changed during a session.** An exercise removed or renamed while a workout is in progress, possibly offline, must not break finishing or syncing the session. History for the removed exercise must stay visible. Tests: Task 11.
5. **First time and bodyweight.** An exercise with no history, with weight 0, or measured in time or reps only must give no warm-up, the suggestion "First time: pick a comfortable weight", a chart that shows "No sessions yet", and no crash or division by zero. Tests: Tasks 9, 12.

---

## Repository layout (created across tasks)

```
Makefile                       make dev | check | test | e2e | gen-api
backend/
  pyproject.toml uv.lock alembic.ini
  migrations/                  Alembic (env.py, versions/)
  src/gymtracker/
    main.py config.py errors.py ratelimit.py
    db/        engine.py base.py rls.py roles.sql
    auth/      models.py tokens.py sessions.py csrf.py magic_link.py google.py deps.py routes.py
    email/     sender.py templates.py
    audit/     models.py service.py
    users/     models.py settings_routes.py consent.py export.py delete.py
    exercises/ models.py search.py routes.py seed.py data/{custom-exercises.yaml,substitutions.yaml}
    plans/     document.py ops.py service.py routes.py
    training/  rounding.py warmup.py e1rm.py progression.py prediction.py volume.py
    workouts/  models.py prepare.py sync.py today.py finish.py routes.py
    progress/  queries.py routes.py
    demo/      generator.py service.py routes.py
  tests/       conftest.py factories.py test_*.py security/test_cross_user.py
frontend/
  package.json vite.config.ts playwright.config.ts
  src/ main.tsx router.tsx styles/ i18n/ api/ offline/ lib/ components/ features/
  e2e/
fixtures/reference-plan.json   invented plan with the owner's artifact's structure
deploy/                        compose, Dockerfiles, Caddyfile, edge-site, scripts, systemd, README runbook
docs/                          adr/ licences.md privacy/ security/
.github/workflows/             ci.yml weekly-security.yml; .github/dependabot.yml
```

---

### Task 1: Repository skeleton, tooling and first CI

**Files:**
- Create: `Makefile`, `README.md` (stub), `.editorconfig`, `docs/adr/0001-python-backend-react-pwa.md`
- Create: `backend/pyproject.toml`, `backend/src/gymtracker/{__init__,main,config,errors}.py`, `backend/tests/{conftest.py,test_health.py}`
- Create: `frontend/` (Vite React TS template trimmed), `frontend/src/main.tsx`, `frontend/src/App.test.tsx`
- Create: `deploy/docker-compose.dev.yml` (postgres `pgvector/pgvector:pg17` on 5432 with databases `gymtracker` and `gymtracker_test`; `axllent/mailpit` on 1025/8025)
- Create: `.github/workflows/ci.yml` (job `check`)
- Modify: `.gitignore` (add `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`, `playwright-report/`, `test-results/`, `coverage/`)

**Interfaces:**
- Produces: `create_app(settings: Settings | None = None) -> FastAPI` in `main.py`. All routers mount under `/api/v1`.
- Produces: `Settings` (pydantic-settings, env prefix `GT_`) with fields `environment: Literal["dev","test","prod"]`, `database_url: str` (app role), `database_owner_url: str` (migrations), `public_url: str`, `secret_key: SecretStr`, `email_backend: Literal["console","smtp"]`, `smtp_host/port/user/password/from_address`, `google_client_id/secret: SecretStr | None`, `demo_enabled: bool = True`, `trusted_proxy_cidr: str = "172.30.77.0/24"`. Accessor `get_settings()` is cached.
- Produces: `ApiError(code: str, status: int, detail: dict | None)`. The handler returns `{"error": {"code": ..., "detail": ...}}`. Codes are stable snake_case strings that the frontend translates.
- Produces: Make targets `make dev` (compose up, migrate, run API on :8000 and Vite on :5173 with `/api` proxy), `make check` (ruff, ruff format --check, mypy --strict, pytest, pnpm lint, pnpm typecheck, pnpm test), `make e2e`, `make gen-api`.

- [ ] **Step 1:** The repository already exists (see "Repository" above). Check you are on `main` with a clean tree (`git status`), then create the working branch `stage-1` (or the worktree from superpowers:using-git-worktrees).
- [ ] **Step 2: Write the failing tests.** In `backend/tests/test_health.py`, `test_health_returns_ok` checks that `GET /api/v1/health` returns 200 and `{"status": "ok"}`. `test_unknown_route_uses_error_envelope` checks that `GET /api/v1/nope` returns 404 with `body["error"]["code"] == "not_found"`. In `frontend/src/App.test.tsx`, `renders root without crashing` renders `<App/>` and expects `getByRole("main")`.
- [ ] **Step 3:** Run `cd backend && uv run pytest -q`. Expected: FAIL (module missing).
- [ ] **Step 4:** Implement `create_app`, the health route, the error envelope (also for FastAPI's validation errors: code `invalid_input`, detail lists field paths) and `Settings`. Set up the frontend with pnpm, TS `strict: true` and `noUncheckedIndexedAccess`. Add ESLint flat config with `eslint-plugin-react-hooks`, `jsx-a11y` and `eslint-plugin-i18next` (`no-literal-string` on JSX text). Write the ADR covering approaches A/B/C (spec §7).
- [ ] **Step 5:** Run `make check`. Expected: all green.
- [ ] **Step 6:** Write CI `check` job: postgres service (pgvector:pg17) plus mailpit service, `astral-sh/setup-uv`, pnpm 10, Node 22, `make check`. Lint it with `actionlint` locally if available. It runs on GitHub after the first push.
- [ ] **Step 7: Commit** `chore: scaffold backend, frontend, dev compose and CI`.

---

### Task 2: Database foundation and row-level security

**Files:**
- Create: `backend/src/gymtracker/db/{engine,base,rls}.py`, `backend/src/gymtracker/db/roles.sql`, `backend/alembic.ini`, `backend/migrations/env.py`, `backend/migrations/versions/0001_users_and_auth.py`
- Create: `backend/src/gymtracker/users/models.py`, `backend/src/gymtracker/auth/models.py`, `backend/src/gymtracker/audit/models.py`
- Test: `backend/tests/test_rls.py`, `backend/tests/conftest.py` (fixtures)

**Interfaces:**
- Produces: `roles.sql` creates role `gymtracker_app` (LOGIN, no BYPASSRLS). The owner role runs migrations and grants `SELECT, INSERT, UPDATE, DELETE` on all tables to `gymtracker_app`. Dev compose and CI run it at init.
- Produces: `async def user_db(user_id: UUID) -> AsyncIterator[AsyncSession]` opens a transaction and runs `SELECT set_config('app.user_id', :uid, true)`. `async def system_db() -> AsyncIterator[AsyncSession]` opens a transaction without a user, used only by `auth/`, `audit/`, demo cleanup and seeding.
- Produces: migration helper `enable_user_rls(table: str, *, allow_global_rows: bool = False) -> None`. It emits `ENABLE` + `FORCE ROW LEVEL SECURITY` and policy `user_isolation`: `USING (user_id = current_setting('app.user_id', true)::uuid)`. With `allow_global_rows`, `USING` also passes `user_id IS NULL`. `WITH CHECK` always requires `user_id = current user`.
- Produces tables:
  - `users`: id uuid pk, email citext unique, created_at, is_demo bool, demo_expires_at, terms_accepted_at, health_consent_at, deleted_at.
  - `user_settings` (RLS): user_id pk/fk, units `kg|lb`, timezone text, locale text default `en`, increments jsonb, default_seconds_per_rep numeric default 3, default_setup_s int default 60.
  - `auth_identities`: user_id, provider `google|email`, subject, unique(provider, subject).
  - `auth_sessions`: id, user_id, token_hash bytea unique, csrf_token text, created_at, last_seen_at, expires_at, user_agent.
  - `login_tokens`: token_hash bytea pk, email, created_at, expires_at, used_at.
  - `audit_log`: id, at, actor_user_id nullable `ON DELETE SET NULL`, action text, target text, meta jsonb.
- Identity and audit tables have no RLS. Only `auth/`, `users/delete.py` and `audit/` touch them; Task 19's test asserts this by grep.
- Test fixtures: `db_url` (migrates `gymtracker_test` once per session, truncates per test), `make_user(email=...) -> User`, `two_users -> tuple[User, User]`.

- [ ] **Step 1: Write failing tests.** In `test_rls.py`:
  - `test_rows_invisible_without_user`: insert `user_settings` for user A via owner connection; via `system_db()` select count → `0`.
  - `test_user_sees_only_own_rows`: settings for A and B; `user_db(A)` sees exactly A's row.
  - `test_cannot_insert_for_other_user`: `user_db(A)` inserting `user_id=B` raises `sqlalchemy.exc.ProgrammingError` (RLS violation).
  - `test_app_role_cannot_bypass`: `SELECT rolbypassrls FROM pg_roles WHERE rolname='gymtracker_app'` → `False`.
- [ ] **Step 2:** Run `uv run pytest tests/test_rls.py -q`. Expected: FAIL.
- [ ] **Step 3:** Implement engine, models, `roles.sql`, Alembic env (async, owner URL), migration 0001 and `enable_rls` usage on `user_settings`.
- [ ] **Step 4:** Run the tests again. Expected: PASS. Also run `uv run alembic downgrade base && uv run alembic upgrade head` cleanly.
- [ ] **Step 5: Commit** `feat(db): base schema, app role and row-level security`.

---

### Task 3: Email sign-in links, sessions, CSRF, rate limits and audit

**Files:**
- Create: `backend/src/gymtracker/auth/{tokens,sessions,csrf,magic_link,deps,routes}.py`, `backend/src/gymtracker/email/{sender,templates}.py`, `backend/src/gymtracker/audit/service.py`, `backend/src/gymtracker/ratelimit.py`, `backend/src/gymtracker/clientip.py`
- Test: `backend/tests/test_auth_email.py`, `backend/tests/test_sessions_csrf.py`, `backend/tests/test_ratelimit.py`

**Interfaces:**
- Produces: `new_token() -> tuple[str, bytes]` (32 random bytes urlsafe-b64, and its sha256). Only hashes are stored.
- Produces: `class EmailSender(Protocol): async def send(self, to: str, subject: str, text: str, html: str) -> None`, plus `ConsoleEmailSender` (logs only the link's path, never the token in prod; dev prints it), `SmtpEmailSender` (aiosmtplib, STARTTLS) and `get_email_sender(settings)`. Dev and CI send through SMTP to Mailpit.
- Produces routes:
  - `POST /api/v1/auth/email/start {email}` → always 202 (no account enumeration). It creates or ensures the user lazily only at verify time. The email contains `{public_url}/auth/verify#token=<token>`: a fragment, so the token is never logged by servers. The page then POSTs it.
  - `POST /api/v1/auth/email/verify {token}` → 200 with `Me`. It marks the token used and creates the user (email identity) if new, plus the session. Errors: `link_expired`, `link_used`, `link_invalid`.
  - `GET /api/v1/auth/me` → `Me {id, email, is_demo, needs_terms: bool, health_consent: bool, csrf_token, settings: Settings}`.
  - `POST /api/v1/auth/logout` → 204. It deletes the session row and clears the cookie.
- Produces: dependency `current_user -> CurrentUser(id: UUID, email: str, is_demo: bool, csrf_token: str)`, raising `ApiError("not_signed_in", 401)`. Dependency `db: AsyncSession` = `user_db(current_user.id)`. A CSRF middleware rejects non-GET/HEAD/OPTIONS under `/api/v1` (except `auth/email/*`, `auth/google/*`, `demo`) without a matching `X-CSRF-Token` → 403 `csrf_failed`.
- Produces: `RateLimiter(limit: int, window_s: int).hit(key: str) -> bool` (in-memory sliding window; the API runs one process, recorded in ADR 0002). Limits: email start 5/15 min per email and 20/15 min per IP; verify 20/15 min per IP; demo 5/hour per IP. Over the limit → 429 `rate_limited` with `Retry-After`.
- Produces: `client_ip(request) -> str`. It uses the `X-Real-IP` header only when the direct peer is inside `settings.trusted_proxy_cidr` (the app's own Caddy); otherwise it uses the peer address.
- Produces: `async def record(db: AsyncSession, action: AuditAction, *, actor: UUID | None, target: str | None = None, meta: dict[str, str] | None = None) -> None`. `AuditAction` is a StrEnum: `sign_in`, `sign_out`, `account_deleted`, `data_exported`, `consent_given`, `consent_withdrawn`, `demo_created`, `plan_reverted`.

- [ ] **Step 1: Write failing tests** (Mailpit is read through its HTTP API in a helper `read_last_link(email)`):
  - `test_start_always_202_even_for_unknown_email`.
  - `test_verify_signs_in_and_sets_cookie`: response sets `gt_session` with `HttpOnly`, `Secure`, `SameSite=lax`. `GET /auth/me` returns the email.
  - `test_link_is_single_use`: the second verify returns 400 `link_used`.
  - `test_link_expires_after_15_minutes`: freeze time +15 min 1 s → `link_expired`.
  - `test_token_not_in_logs`: run with `caplog`; the raw token never appears.
  - `test_post_without_csrf_rejected`: authenticated `POST /auth/logout` without the header → 403 `csrf_failed`; with the header → 204.
  - `test_email_start_rate_limited`: the 6th start for the same email within 15 min → 429.
  - `test_forwarded_ip_ignored_from_untrusted_peer`: peer `10.9.9.9` with `X-Real-IP: 1.2.3.4` gives `client_ip == "10.9.9.9"`.
  - `test_sign_in_audited_without_email_body`: the audit row has `action == "sign_in"` and `meta` without the token.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Sessions: on each authenticated request, if `last_seen_at` is older than 1 hour, extend `expires_at` to now + 30 days. Expired sessions → 401.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): email sign-in links, sessions, CSRF, rate limits, audit`.

---

### Task 4: Google sign-in

**Files:**
- Create: `backend/src/gymtracker/auth/google.py`
- Modify: `backend/src/gymtracker/auth/routes.py`
- Test: `backend/tests/test_auth_google.py` (respx mocks Google discovery, token and JWKS)

**Interfaces:**
- Produces: `GET /api/v1/auth/google/start` → 302 to Google, with state and nonce in a signed short-lived cookie `gt_oauth` (Starlette `SessionMiddleware` limited to that cookie, `max_age=600`). `GET /api/v1/auth/google/callback` → 302 to `/` on success, or to `/sign-in?error=<code>`.
- Rules: require `email_verified == true`, else error `google_email_unverified`. Look up an identity by `(google, sub)`. If there is none but a user with the same email exists, link it. Otherwise create a user. Route returns 404 `google_not_configured` when the client id is unset.

- [ ] **Step 1: Write failing tests:** `test_google_new_user_created`, `test_google_links_existing_email_user` (one user, two identities), `test_google_unverified_email_rejected`, `test_google_state_mismatch_rejected` (→ redirect with `error=sign_in_failed`), `test_google_disabled_without_client_id`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with `authlib.integrations.starlette_client.OAuth`, using server metadata `https://accounts.google.com/.well-known/openid-configuration` and scope `openid email profile`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): Google sign-in with account linking`.

---

### Task 5: Settings, terms, health-data consent, export and account deletion

**Files:**
- Create: `backend/src/gymtracker/users/{settings_routes,consent,export,delete}.py`
- Test: `backend/tests/test_users.py`

**Interfaces:**
- Produces:
  - `GET/PUT /api/v1/me/settings` with body `SettingsIn {units: "kg"|"lb", timezone: str (validated by zoneinfo), locale: "en", increments: Increments, default_seconds_per_rep: float 1–10, default_setup_s: int 0–600}`.
  - `Increments {barbell: 2.5, dumbbell: 2.0, machine: 5.0, cable: 2.5, kettlebell: 4.0, other: 1.0}` (kg, defaults shown, each 0.25–20).
- Produces: `POST /api/v1/me/terms` (sets `terms_accepted_at`). `POST /api/v1/me/consent/health` → `health_consent_at=now`, audited. `DELETE /api/v1/me/consent/health` → clears it, sets `performed_sets.pain = NULL` for the user (that table is added in Task 11; this task adds a hook `on_health_consent_withdrawn` list that Task 11 registers into), audited.
- Produces: `GET /api/v1/me/export` → JSON download `{exported_at, user, settings, custom_exercises, plans (all revisions), sessions (with sets)}`, audited. Other modules register exporters via `register_exporter(name: str, fn: Callable[[AsyncSession], Awaitable[list[dict]]])`.
- Produces: `DELETE /api/v1/me {confirm_email}` → 204 when it matches. It deletes the user row (all user tables `ON DELETE CASCADE`), deletes sessions and audits `account_deleted` with actor NULL and target = a random deletion id (no email). A mismatch gives 400 `confirm_mismatch`.
- Produces: dependency `require_health_consent`, which raises 403 `health_consent_required` (used by Task 11 when pain is sent).

- [ ] **Step 1: Write failing tests:** `test_settings_default_values`, `test_invalid_timezone_rejected`, `test_consent_withdraw_clears_pain` (uses a hook stub for now), `test_export_contains_only_own_data` (two users), `test_delete_account_removes_everything` (counts in every user table = 0 for that id; the other user is untouched), `test_delete_requires_matching_email`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(users): settings, consent, export and deletion`.

---

### Task 6: Exercise library, seed and search

**Files:**
- Create: `backend/src/gymtracker/exercises/{models,search,routes,seed}.py`, `backend/migrations/versions/0002_exercises.py`
- Create: `backend/src/gymtracker/exercises/data/custom-exercises.yaml`, `backend/src/gymtracker/exercises/data/substitutions.yaml`, `docs/licences.md`
- Test: `backend/tests/test_exercises.py`, `backend/tests/test_seed.py`

**Interfaces:**
- Produces tables:
  - `exercises`: id, slug unique, owner_user_id nullable (RLS with `allow_global_rows`; the policy column is named `user_id`), category, equipment, pattern, body_region `upper|lower|core|full`, measure `weight_reps|reps|time|distance|intervals`, is_unilateral, primary_muscles text[], secondary_muscles text[], images text[], source `free-exercise-db|gymtracker|user`.
  - `exercise_texts`: exercise_id, lang, name, aliases text[], instructions text[], cues text[], tsv generated column, plus a pg_trgm index on name.
  - `exercise_substitutions`: from_id, to_id, reason jsonb `{lang: text}`.
- Produces: `search_exercises(db, *, q: str | None, muscles: list[str], equipment: list[str], pattern: str | None, lang: str, limit: int = 50, offset: int = 0) -> list[ExerciseSummary]`. Ranking: exact or prefix name match first, then `ts_rank` + trigram similarity. Returns global and the user's own exercises.
- Produces routes: `GET /api/v1/exercises?q&muscle&equipment&pattern`, `GET /api/v1/exercises/{slug}` (→ `ExerciseDetail` with substitutions), `POST /api/v1/exercises` (custom, slug `custom-<8 hex>`), `PUT/DELETE /api/v1/exercises/{slug}` (own only; global → 403 `not_editable`), `GET /api/v1/muscles`, `GET /api/v1/equipment`.
- Produces: CLI `uv run python -m gymtracker.exercises.seed [--media-dir PATH]`. It is idempotent (upsert by slug).
  - It downloads `https://github.com/yuhonas/free-exercise-db` at a **pinned commit SHA** (constant `FREE_EXERCISE_DB_SHA`): `dist/exercises.json` and images into `media-dir/free-exercise-db/`.
  - Mapping:
    - slug = dataset `id` lowercased.
    - measure: `category in {cardio}` → `time`; `stretching` → `time`; `equipment == "body only"` → `reps`; else `weight_reps`.
    - is_unilateral when the name matches `/(single|one)[- ](arm|leg)|alternat|unilateral|lunge|split squat|step-?up/i`.
    - body_region `lower` when the primary muscle is in {quadriceps, hamstrings, glutes, calves, adductors, abductors}, `core` for {abdominals, lower back}, else `upper`.
    - pattern from `force` + `mechanic`.
  - It also loads our YAML: at least these 24 rehab or mobility exercises, each with cues and body-area tags: band external rotation, band internal rotation, wall slide, chin tuck, Pallof press, dead bug, bird dog, side plank, Copenhagen plank, clamshell, glute bridge (single-leg), 90/90 hip switch, cat-cow, terminal knee extension, Spanish squat, wall sit, eccentric heel drop, single-leg calf raise, wrist flexor curl, wrist extensor curl, prone Y-T-W, scapular push-up, McGill curl-up, hip airplane. Plus ≥ 30 substitution pairs with reasons.
- `docs/licences.md` records free-exercise-db's licence. **Step 1 verifies it** by fetching `LICENSE` at the pinned SHA. If it is not Unlicense or public domain, stop and report.

- [ ] **Step 1:** Fetch the licence at the chosen SHA and record it in `docs/licences.md` (repo, SHA, licence name, date checked).
- [ ] **Step 2: Write failing tests:**
  - `test_seed_is_idempotent`: run twice on a 5-exercise sample fixture `tests/data/free-exercise-sample.json`; count is stable.
  - `test_mapping_rules`: sample "Barbell Squat" gives `lower`/`weight_reps`/not unilateral; "One Arm Dumbbell Row" is unilateral; a stretching item gives `time`.
  - `test_search_prefix_beats_fuzzy`: `q="bench"` ranks "Bench Press" before "Close-Grip Bench Press" before unrelated entries.
  - `test_search_filters_by_muscle_and_equipment`.
  - `test_custom_exercise_private`: B can't see or edit A's custom exercise (404).
  - `test_global_exercise_not_editable`.
  - `test_substitutions_have_reasons`: every YAML pair has an `en` reason, and both slugs exist after seeding.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement. Media are served by the web container from `/media/` (Task 20), never hot-linked to GitHub.
- [ ] **Step 5:** Run. Expected: PASS. Then run the real seed against dev and check that more than 800 exercises plus 24 custom ones load.
- [ ] **Step 6: Commit** `feat(exercises): library seed, licences, search and custom exercises`.

---

### Task 7: Plan document model and the reference-plan acceptance test

**Files:**
- Create: `backend/src/gymtracker/plans/document.py`, `fixtures/reference-plan.json`
- Test: `backend/tests/test_plan_document.py`

**Interfaces (Pydantic v2; every id is a client- or server-generated string uuid; all models `extra="forbid"`):**
```
PlanDocument   name: str(1..80); notes: str (markdown, ≤ 20k); schedule: Literal["weekdays","rotation"];
               started_on: date | None; deload: Deload | None; ramp_up: list[RampStep];
               substitutions: list[PlanSubstitution]; workouts: list[Workout]
Deload         every_weeks: int(2..16); set_factor: float = 0.5
RampStep       until_week: int; percent: int(10..100)          # stored and shown; not applied to suggestions in stage 1
PlanSubstitution  avoid: str (exercise slug or free text); use: str (slug); reason: str
Workout        id; name; weekday: int(0..6) | None; notes: str; sections: list[Section]
Section        id; name: str | None (None = unnamed, header hidden); items: list[Item]
Item           = ExerciseItem | GroupItem   (discriminator "type")
ExerciseItem   type="exercise"; id; exercise: str (slug); sets: list[SetPrescription];
               warmup: WarmupConfig; progression: ProgressionRule; seconds_per_rep: float | None;
               tempo: str | None (display, e.g. "3-2-3"); start_side: Literal["left","right"] | None;
               cues: str; notes: str; protects: list[str]
SetPrescription id; target: Target; weight_kg: Decimal | None; rest_s: int(0..900);
               side: Literal["each","left","right"] | None   # None = bilateral
Target         = RepsTarget{kind="reps", min, max} | TimeTarget{kind="time", min_s, max_s}
               | DistanceTarget{kind="distance", meters, estimated_s: int | None}
               | IntervalTarget{kind="intervals", rounds, work_s, easy_s}
WarmupConfig   enabled: bool = False; sets: list[WarmupStep] = [WarmupStep(percent=40, reps=10)]
WarmupStep     percent: int(10..95); reps: int(1..30)
ProgressionRule kind: Literal["double","none"] = "double"; increment_kg: Decimal | None; hold_if_pain_at_least: int = 4
GroupItem      type="group"; id; kind: Literal["superset","circuit"]; rounds: int(1..20);
               rest_after_round_s: int; members: list[GroupMember](2..8)
GroupMember    id; exercise: str; target: Target; weight_kg: Decimal | None; side; cues: str
```
- Validators: ids are unique across the whole document; `min ≤ max`; per-side counts come from `side` (right 4, left 3 = three `each` sets plus one `right` set); `weekday` is unique per workout only when `schedule == "weekdays"`.
- Produces: `PlanDocument.model_json_schema()` is exported for Task 14's type generation.

**The fixture** `fixtures/reference-plan.json` is invented content with all structural features listed in spec §1: three workouts on Mon/Wed/Fri, plan notes listing non-gym days and stop signals, a 10-minute warm-up section of six items (some timed, some one-sided), sections named "Main", "Accessory" and "Finisher", two supersets, one cable superset, rep ranges 6–8 and 12–15, a 30–40 s per-side hold, tempo "3-2-3" with `seconds_per_rep: 8`, one item with three `each` sets plus one `right` set and `start_side: "right"`, intervals 6 × 20 s / 40 s, rowing 4 × 250 m with 60 s rest, `protects` tags, ≥ 4 plan substitutions with reasons, `ramp_up` 50/65/80/100 over 8 weeks, `deload.every_weeks = 7`, and progression `hold_if_pain_at_least: 4`. Only slugs that exist after Task 6's seed are used.

- [ ] **Step 1: Write failing tests:**
  - `test_reference_plan_round_trips`: `PlanDocument.model_validate_json(text).model_dump_json()` re-validates and equals the original after `json.loads` comparison.
  - `test_reference_plan_covers_every_feature`: assertions on the parsed fixture, such as `any(s.side == "right" for s in all_sets)`, `any(isinstance(t, IntervalTarget) ...)`, `any(g.kind == "superset")`, `doc.deload.every_weeks == 7`, `[r.percent for r in doc.ramp_up] == [50, 65, 80, 100]`, a section named "Finisher" exists, and a section with `name is None` is allowed in a second inline doc.
  - `test_reference_plan_slugs_exist`: after seeding, every slug resolves.
  - `test_duplicate_ids_rejected`, `test_min_greater_than_max_rejected`, `test_unknown_field_rejected`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the models and write the fixture.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(plans): plan document model with reference-plan acceptance test`.

---

### Task 8: Plan operations, revisions and undo

**Files:**
- Create: `backend/src/gymtracker/plans/{ops,service,routes}.py`, `backend/migrations/versions/0003_plans.py`, `docs/adr/0003-plans-as-documents.md`
- Test: `backend/tests/test_plan_ops.py` (pure), `backend/tests/test_plans_api.py`

**Interfaces:**
- Tables (RLS):
  - `plans`: id, user_id, is_active bool (partial unique index: one active per user), current_revision_id, created_at, archived_at.
  - `plan_revisions`: id, plan_id, user_id, number int, created_at, actor_kind `user|agent|system`, actor_label text, reason text, ops jsonb, inverse_ops jsonb, touched_ids text[], snapshot jsonb (PlanDocument), undoes_revision_id nullable.
- Ops (pydantic, discriminator `op`), addressed by entity id anywhere in the tree (plan root id = `"plan"`):
  - `InsertOp{op="insert", parent_id, index, entity}` (entity: Workout | Section | Item | SetPrescription | GroupMember, validated against the parent's child type)
  - `UpdateOp{op="update", id, fields: dict}` (only scalar or leaf fields of that entity; children change via insert/delete/move)
  - `DeleteOp{op="delete", id}`
  - `MoveOp{op="move", id, parent_id, index}`
- Produces: `apply_ops(doc: PlanDocument, ops: list[Op]) -> AppliedOps(doc: PlanDocument, inverse: list[Op], touched: set[str])`. It is pure and all-or-nothing. It raises `OpError(code)` with codes `unknown_id`, `wrong_parent_type`, `index_out_of_range` and `invalid_fields`. The result is re-validated as a `PlanDocument`. `inverse` applied to the result yields the original doc. `touched` contains the ids of entities inserted, updated, deleted or moved, plus their deleted descendants.
- Produces service methods:
  - `create_plan(db, user, doc, *, actor) -> Plan`
  - `change_plan(db, user, plan_id, base_revision_id, ops, *, actor: Actor, reason: str | None) -> Revision` raises 409 `plan_changed` if base ≠ current.
  - `undo_revision(db, user, plan_id, revision_id, mode: Literal["only_this","restore_before"]) -> Revision`.
  - `list_revisions(db, plan_id) -> list[RevisionSummary]`.
  - `conflicts(db, plan_id, revision_id) -> list[str]` (ids touched by both that revision and any later one).
- Undo semantics, per spec §9.2:
  - `only_this` applies the stored inverse to the current doc, skipping inverse ops whose target id no longer exists and keeping newer values for conflicting fields (an inverse `update` drops fields that a later revision changed on the same id).
  - `restore_before` sets the doc to the snapshot of revision n−1.
  - Both create a new revision (`undoes_revision_id` set, actor_kind of the caller) and audit `plan_reverted`. History is never rewritten.
- Actor: `Actor(kind: Literal["user","agent","system"], label: str)`. Stage 1 always passes `Actor("user", "You")`; stage 2 passes agent names.
- Routes:
  - `GET /api/v1/plans`, `POST /api/v1/plans {document}`, `GET /api/v1/plans/{id}` → `PlanOut{id, is_active, revision_id, document, prediction}` (prediction comes from Task 10; until then it is `null`).
  - `PATCH /api/v1/plans/{id} {base_revision_id, ops, reason?}`, `POST /api/v1/plans/{id}/activate`, `DELETE /api/v1/plans/{id}` (archive).
  - `GET /api/v1/plans/{id}/revisions`, `GET /api/v1/plans/{id}/revisions/{rev}/conflicts`, `POST /api/v1/plans/{id}/revisions/{rev}/undo {mode}`.
  - `POST /api/v1/plans/import {document}` (validates; used for the reference fixture and, in stage 2, the owner's private plan).

- [ ] **Step 1: Write failing pure tests**:
  - Use Hypothesis: `test_inverse_restores_original` generates random valid op sequences on the reference fixture, asserting `apply(apply(doc, ops).inverse) == doc`.
  - `test_ops_atomic_on_error`: a list whose 2nd op has an unknown id leaves the doc unchanged and raises `unknown_id`.
  - `test_insert_wrong_type_rejected`: a Section under a Section → `wrong_parent_type`.
  - `test_touched_includes_deleted_children`.
- [ ] **Step 2: Write failing API tests:**
  - `test_patch_creates_revision_with_actor_and_reason`.
  - `test_stale_base_revision_409`.
  - `test_undo_only_this_keeps_later_change`: rev2 changes Friday rest, rev3 changes Monday sets; undoing rev2 restores Friday and keeps Monday.
  - `test_undo_conflict_keeps_newer_field`: rev2 sets rest 90, rev3 sets the same rest 120; `only_this` on rev2 leaves 120, and `conflicts` returns that set id.
  - `test_restore_before_returns_snapshot`.
  - `test_one_active_plan`.
  - `test_plan_invisible_to_other_user` (404).
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement and write ADR 0003 (why documents + ops: one code path for editor, undo and MCP; trade-off: no SQL joins into plan internals).
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6: Commit** `feat(plans): id-addressed ops, revisions and undo`.

---

### Task 9: Training rules: rounding, warm-ups, one-rep max and progression

**Files:**
- Create: `backend/src/gymtracker/training/{rounding,warmup,e1rm,progression}.py`
- Test: `backend/tests/training/test_{rounding,warmup,e1rm,progression}.py`

All functions are pure, using `Decimal` for kg, and have no database access.

**Interfaces:**
- `increment_for(equipment: str, increments: Increments) -> Decimal`
- `round_to_increment(kg: Decimal, step: Decimal) -> Decimal` rounds to the nearest step, halves up.
- `compute_warmups(cfg: WarmupConfig, *, working_kg: Decimal | None, first_working_kg: Decimal | None, step: Decimal) -> list[WarmupSet(kg: Decimal, reps: int)]`
  - Returns `[]` when not enabled, or when `working_kg` is None or ≤ 0.
  - Each set is `round(working × percent/100)`. If the result is ≥ `first_working_kg` (when known), it is capped at `first_working_kg − step`, and a set ≤ 0 is dropped.
- `epley(kg: Decimal, reps: int) -> Decimal | None`: `None` if reps < 1 or kg ≤ 0; `kg` if reps == 1; else `kg × (1 + reps/30)`, quantised to 0.1.
- `suggest(rule: ProgressionRule, sets: list[SetPrescription], last: list[LastSet] | None, *, last_max_pain: int | None, step: Decimal, deload_week: bool) -> Suggestion`
  - `LastSet(kg: Decimal | None, reps: int | None, side)`.
  - `Suggestion(sets: list[SetSuggestion(kg: Decimal | None, reps: int | None)], reason: Literal["no_history","increase","same_more_reps","hold_pain","deload","manual"])`.
- Progression rules, in order:
  1. no `last` → planned weights and reps (or None), `no_history`;
  2. `deload_week` → last weights, half the working sets (`ceil(n × set_factor)`), `deload`;
  3. `last_max_pain ≥ rule.hold_if_pain_at_least` → last weights, `hold_pain`;
  4. `rule.kind == "none"` → last values, `manual`;
  5. every working set reached the rep range max → each set's last kg + increment (`rule.increment_kg`, or the default: `+2.5` upper body barbell/cable/machine, `+5` lower body barbell/machine, dumbbell `+2`), reps = range min, `increase`;
  6. else → last kg per set, reps = last reps + 1 capped at max, `same_more_reps`.

  Per-set: weights ramp across sets, so suggestions are index-aligned to last time's sets. Extra planned sets copy the last suggested set.
- `default_increment(body_region: str, equipment: str) -> Decimal`.

- [ ] **Step 1: Write failing tests** (exact values):
  - `round_to_increment(Decimal("23.9"), Decimal("2.5")) == Decimal("25.0")`; `(Decimal("22.4"), 2.5) == 22.5`.
  - Warm-up: working 60, step 2.5 → `[WarmupSet(25.0, 10)]` (24 → 25). With 80% added → `[(25.0,10),(47.5,6)]`.
  - Warm-up cap: working 60, first working 20, step 2.5 → 40% rounds to 25.0, which is ≥ 20, so it is capped to `first_working − step`: `== [WarmupSet(Decimal("17.5"), 10)]`.
  - Warm-up: `working_kg=None` → `[]`; `working_kg=0` → `[]`.
  - `epley(100, 5) == Decimal("116.7")`; `epley(100,1) == 100`; `epley(0, 5) is None`; `epley(50, 0) is None`.
  - Progression: last `[(50,10),(55,10),(57.5,10)]`, range 8–10, upper barbell → `increase`, `[52.5,57.5,60]`, reps 8.
  - Last `[(50,10),(55,9),(57.5,8)]` → `same_more_reps`, reps `[10,10,9]`, weights unchanged.
  - Pain 4 → `hold_pain`. Pain 3 → not held. No history → `no_history` with planned weight or None.
  - Deload with 3 sets → 2 sets (ceil 1.5).
  - Lower-body barbell default increment `5`; dumbbell `2`.
- [ ] **Step 2:** Run `uv run pytest tests/training -q`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(training): rounding, warm-ups, e1RM and double progression`.

---

### Task 10: Time prediction, learned correction and weekly sets per muscle

**Files:**
- Create: `backend/src/gymtracker/training/{prediction,volume}.py`
- Modify: `backend/src/gymtracker/plans/routes.py` (fill `prediction`)
- Test: `backend/tests/training/test_prediction.py`, `backend/tests/training/test_volume.py`

**Interfaces:**
- `work_seconds(target: Target, spr: float) -> int`:
  - reps → `max × spr`;
  - time → `max_s`;
  - distance → `estimated_s` or `round(meters / 3.5)`;
  - intervals → `rounds × (work_s + easy_s)`.
- `predict_item(item: Item, *, spr_default: float, setup_s: int, warmup_count: int) -> ItemPrediction(work_s: int, total_s: int)`:
  - Exercise: for each set, work × (2 if side == "each" else 1); rest after every set except the last; each warm-up set adds `10 reps × spr + 60 s`; plus `setup_s`.
  - Group: `rounds × Σ member work + (rounds − 1) × rest_after_round_s + setup_s`.
  - `work_s` excludes setup (it is used for corrections).
- `predict_workout(workout, *, settings, warmup_counts: dict[str,int], corrections: dict[str, float]) -> WorkoutPrediction(total_s, by_section: dict[str,int], by_item: dict[str,int])`. The correction factor multiplies an item's `work_s` part.
- `correction_factor(ratios: list[float]) -> float | None`: `None` if fewer than 3 ratios; else the median of the last 10, clamped to [0.5, 2.0].
- `weekly_sets_by_muscle(doc, exercises: Mapping[str, ExerciseInfo]) -> dict[str, float]`: working sets only; primary muscle +1, secondary +0.5; `each` sets count once; group members count `rounds`.
- `PlanOut.prediction = {workouts: {workout_id: WorkoutPrediction}, week_total_s, sets_by_muscle}`.

- [ ] **Step 1: Write failing tests:**
  - `test_spec_example`: 3 × 10 reps, spr 3, rest 120, setup 60 → `total_s == 390` (spec §9.6: ≈ 6½ min).
  - `test_each_side_doubles_work_not_rest`: 2 × `each` 10 reps, rest 60 → `2×60 + 60 + 60 == 240`.
  - `test_warmup_adds_time`: example above + 1 warm-up → `390 + 90 == 480`.
  - `test_group_rounds`: 3 rounds, members 10 reps and 30 s time, rest 90 → `3×(30+30) + 180 + 60 == 420`.
  - `test_distance_and_intervals`: 4 × 250 m, rest 60, no estimate → `4×71 + 180 + 60 == 524`; 6 × (20+40) → 360 + 60.
  - `test_correction_needs_three_sessions`: `correction_factor([1.2, 1.3]) is None`; `([1.2,1.3,1.1]) == 1.2`; `([5,5,5]) == 2.0`.
  - `test_reference_plan_predicts_every_workout`: all three > 0, with no exceptions.
  - Volume: `test_primary_and_secondary_counting` and `test_warmups_excluded`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement and wire prediction into `GET/PATCH /plans/{id}` (corrections read from Task 11's table once it exists; this task passes `{}`).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(training): time prediction, corrections and weekly volume`.

---

### Task 11: Workout sessions, preparation, offline sync, Today and finishing

**Files:**
- Create: `backend/src/gymtracker/workouts/{models,prepare,sync,today,finish,routes}.py`, `backend/migrations/versions/0004_workouts.py`
- Test: `backend/tests/test_prepare.py`, `backend/tests/test_sync.py`, `backend/tests/test_today.py`, `backend/tests/test_finish.py`

**Interfaces:**
- Tables (RLS):
  - `workout_sessions`: id uuid (client-generated) pk, user_id, plan_id nullable, plan_revision_id nullable, workout_id text, workout_name text, snapshot jsonb (Workout as prepared, then as performed), status `active|finished|abandoned`, started_at, ended_at, predicted_s, client_updated_at, server_updated_at.
  - `performed_sets`: id uuid (client-generated) pk, user_id, session_id fk cascade, item_id, section_id, exercise_slug, set_index, kind `warmup|working`, side `left|right|null`, weight_kg numeric(7,3), reps, duration_s, distance_m, pain smallint 0–10, note text(≤ 500), rest_taken_s, started_at, completed_at, deleted bool, client_updated_at.
  - `time_corrections`: user_id, exercise_slug, ratios numeric[] (last 10).
  - Index `(user_id, exercise_slug, completed_at desc)`.
- Produces: `POST /api/v1/workouts/prepare {plan_id, workout_id}` → `PreparedWorkout {session_template: {workout snapshot, plan_revision_id}, items: [{item_id, exercise: ExerciseSummary, substitutes: [ExerciseSummary], last: LastSession | None, suggestion: Suggestion, warmups: [WarmupSet], step_kg}], prediction: WorkoutPrediction, deload_week: bool}`.
  - The client caches this whole object for offline use.
  - `LastSession {date, sets: [LastSet + pain]}` is the most recent *finished* session's working sets of that exercise, any plan.
  - `working_kg` for warm-ups is the heaviest working kg of `last`, else the first planned weight.
  - Deload week: `plan.started_on` set and `((today_local − started_on).days // 7 + 1) % every_weeks == 0`.
- Produces: `POST /api/v1/sync {sessions: [SessionUpsert], sets: [SetUpsert]}` → `{accepted_ids: [...], rejected: [{id, code}]}`.
  - Each item is upserted by id with last-write-wins on `client_updated_at`.
  - An id that exists for another user is rejected with `id_conflict` (detected because RLS hides it while insert hits the PK). It is never overwritten and never leaks existence beyond that code.
  - `pain` without health consent → rejected `health_consent_required`, the set is stored without pain.
  - A session with `status="finished"` triggers `finish_session`.
  - Max 500 sets per request.
- Produces: `finish_session(db, user, session_id) -> SessionSummary {duration_s, predicted_s, items: [{exercise_slug, records: [Literal["heaviest","e1rm","volume"]], compared_to_last: {kg_delta_top, reps_delta_total}}]}`. It updates `time_corrections` with `actual_work_s / predicted_work_s` per item (actual = last `completed_at` − first `started_at` of that item's sets, working + warm-up). Exposed as `GET /api/v1/sessions/{id}/summary`.
- Produces: `GET /api/v1/today` → `{plan_id, workouts: [{workout_id, name, predicted_s, reason: "weekday"|"next_in_rotation"}], active_session_id | None}`. It uses `ZoneInfo(settings.timezone)`. Rotation is the workout after the last finished one of this plan, else the first.
- Produces: `GET /api/v1/sessions?limit&before`, `GET /api/v1/sessions/{id}` (with sets), `DELETE /api/v1/sessions/{id}`.
- Registers: consent-withdraw hook (nulls `pain`) and exporter `sessions`.

- [ ] **Step 1: Write failing tests**:
  - Prepare: `test_prepare_uses_last_finished_session` (ignores the active one); `test_prepare_no_history` (`last is None`, `warmups == []` when no planned weight, suggestion reason `no_history`); `test_prepare_deload_week_halves_sets`; `test_prepare_lists_substitutes`.
  - Sync (Review Focus 1): `test_same_set_twice_stored_once`; `test_older_edit_does_not_overwrite_newer`; `test_set_id_of_other_user_rejected_not_overwritten` (B syncs A's set id → `rejected[0].code == "id_conflict"`, A's row unchanged); `test_pain_without_consent_dropped`; `test_more_than_500_sets_rejected_422`.
  - Plan changes mid-session (Review Focus 4): `test_finish_after_exercise_removed_from_plan`. Prepare, delete the item from the plan via ops, sync sets and finish: summary OK, and `GET /progress/exercises/{slug}` (Task 12) later still shows it. For now assert the sets are stored with `exercise_slug`.
  - Today (Review Focus 2): `test_today_uses_user_timezone`. Plan Mon/Wed/Fri; user tz `America/Los_Angeles`; frozen UTC time Tue 06:30 is Mon 22:30 local → Monday's workout. `test_today_rotation_next_after_last_finished`.
  - Finish: `test_summary_marks_heaviest_record`; `test_time_correction_recorded`; `test_warmups_excluded_from_records`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Pass corrections from `time_corrections` into `predict_workout` (completing Task 10's wiring).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(workouts): prepare, offline sync, today and session summary`.

---

### Task 12: Progress API (per exercise and basic overview)

**Files:**
- Create: `backend/src/gymtracker/progress/{queries,routes}.py`
- Test: `backend/tests/test_progress.py`

**Interfaces:**
- `GET /api/v1/progress/exercises/{slug}?from&to` → `ExerciseProgress`:
  - `points: [{session_id, date, heaviest_kg, e1rm_kg, volume_kg, best_reps, best_time_s, best_distance_m, max_pain, side}]`
  - `records: {heaviest, e1rm, volume}` (each `{value, date}`)
  - `sessions: [{date, sets: [...]}]`
  - `measure`, `unilateral: bool`
  - Working sets only. One point per session, or per session and side when unilateral. Volume = Σ kg × reps.
- `GET /api/v1/progress/overview?weeks=8` → `{weeks: [{week_start, done, planned}], recent_sessions: [...]}`. `planned` = workouts in the active plan per week (the weekday count or, for rotation, the number of workouts). Weeks start Monday in the user's time zone.

- [ ] **Step 1: Write failing tests:**
  - `test_points_use_working_sets_only`.
  - `test_records_flags`.
  - `test_unilateral_split_by_side`.
  - `test_bodyweight_exercise_has_reps_not_kg` (Review Focus 5: `heaviest_kg is None`, `best_reps` set, no ZeroDivisionError).
  - `test_no_history_returns_empty_points` (200, `points == []`).
  - `test_overview_done_vs_planned`.
  - `test_other_users_sessions_never_counted`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(progress): per-exercise series, records and weekly overview`.

---

### Task 13: Demo accounts

**Files:**
- Create: `backend/src/gymtracker/demo/{generator,service,routes}.py`
- Test: `backend/tests/test_demo.py`

**Interfaces:**
- `build_demo_history(*, today: date, seed: int = 7) -> DemoData(plan: PlanDocument, sessions: list[SessionUpsert], sets: list[SetUpsert])`. It is deterministic.
  - The plan is the reference fixture renamed to "Demo full-body plan".
  - 12 weeks of history, 3 sessions a week, with ~90% attendance, ramped sets and plausible progression (weights follow `suggest()`, so charts look real).
  - Occasional pain 1–3.
  - Times consistent with predictions ±15%.
  - All names and notes are invented.
- `POST /api/v1/demo` → creates a user `demo-<uuid>@demo.invalid` with `is_demo`, `demo_expires_at = now + 24 h`, terms accepted and health consent given. It seeds the data, signs in and returns `Me`.
  - Rate limits: 5/hour per IP, and a global cap of 500 live demos (→ 503 `demo_busy`).
  - Disabled when `demo_enabled` is false (404).
- `cleanup_expired_demos(db) -> int` deletes expired demo users. It runs every 15 minutes from a lifespan background task and once at startup.
- Dependency `forbid_demo` raises 403 `not_in_demo`. It is applied to `DELETE /me/consent/health`, `GET /me/export` and (later) agent and import routes. Account deletion stays allowed.

- [ ] **Step 1: Write failing tests:** `test_demo_history_is_deterministic`, `test_demo_creates_private_copy` (two demos see only their own data), `test_demo_expires_and_is_deleted` (freeze time +24 h 1 min → cleanup returns 1 and the user is gone with all rows), `test_demo_rate_limited`, `test_demo_cannot_export`, `test_demo_charts_have_points` (progress for a main lift returns ≥ 30 points).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(demo): private expiring demo accounts with invented history`.

---

### Task 14: Frontend foundation: design tokens, i18n, API client, shell and sign-in

**Files:**
- Create:
  - `frontend/src/styles/{tokens.css,base.css}`
  - `frontend/src/i18n/{index.ts,en.json}`
  - `frontend/src/api/{client.ts,schema.d.ts (generated),queries.ts}`
  - `frontend/src/lib/{units.ts,time.ts,sentences.ts}`
  - `frontend/src/components/{Button,Stepper,Sheet,Field,BottomNav,Sidebar,AppShell,DemoBanner,ErrorState,EmptyState}.tsx`
  - `frontend/src/features/auth/{SignIn,CheckEmail,Verify,Onboarding}.tsx`
  - `frontend/src/router.tsx`
- Modify: `Makefile` (`gen-api`: export `/openapi.json` from `create_app()` → `openapi-typescript`)
- Test: `frontend/src/lib/*.test.ts`, `frontend/src/features/auth/*.test.tsx`, `frontend/e2e/auth.spec.ts`

**Interfaces:**
- `tokens.css` defines every colour in Global Constraints as CSS variables (`--dusk-900:#1c2e46`, `--dusk-600:#4a6580`, `--mist-100:#dfe8ec`, `--mist-300:#b4c9d3`, `--paper:#fbfcfd`, `--soft:#e8eef1`, `--mute:#586a7b`, `--bar:#4a6f92`, `--sand:#d9c8b0`, `--select:#f2ebe0`, `--select-edge:#b99f78`, `--warn-bg:#f3ebdf`), a type scale and spacing.
  - Golos Text comes from `@fontsource/golos-text` with Latin and Cyrillic subsets and weights 400/500/600.
  - `font-variant-numeric: tabular-nums` on `.num`.
  - Copy values from `docs/design/mockups/phone-core-screens.html` where it defines more.
- `api/client.ts`: `api<T>(path, init?) -> Promise<T>` with `credentials: "same-origin"`. It adds `X-CSRF-Token` from the cached `Me` on non-GET requests and throws `ApiErrorClass{code, status, detail}`. On 401 it redirects to `/sign-in`.
- `lib/units.ts`:
  - `toDisplay(kg: string, units) -> number`: lb is rounded to 0.1 and kg is kept to 3 decimals, trimming trailing zeros.
  - `fromDisplay(value: number, units) -> string` gives kg as a decimal string with 3 dp.
  - `stepFor(units, stepKg) -> number`: lb steps are 5 lb for barbell plates and 2.5 lb otherwise, mapped from the kg increment class.
- `lib/sentences.ts`: `describeChange(today: {kg?: number; reps?: number}, last?: {...}, units) -> {key: string, values: Record<string, string>}` returns i18n keys:
  - `change.first_time` ("First time: pick a comfortable weight")
  - `change.same` ("Same as last time")
  - `change.more_kg` ("{{amount}} more than last time")
  - `change.less_kg`
  - `change.more_reps` ("{{n}} rep more than last time", with plural forms)
  - `change.fewer_reps`
- Routes:
  - Public: `/sign-in`, `/auth/verify`, `/privacy`.
  - Authenticated: `/onboarding`, `/` (Today), `/workout/$sessionId`, `/plan`, `/plan/$planId`, `/plan/$planId/history`, `/exercises`, `/exercises/$slug`, `/progress`, `/settings`.
  - `AppShell` renders `BottomNav` (Today, Plan, Progress, Rehab) under 900 px and `Sidebar` (Today, Plan, Progress, Exercises, Rehab, Agents) at ≥ 900 px. Rehab and Agents show a "Coming in a later update" `EmptyState` in stage 1.
- Onboarding: terms acceptance (required), an optional health-data consent checkbox with a plain explanation (unticked by default), and units and time zone (auto-detected via `Intl.DateTimeFormat().resolvedOptions().timeZone`).
- Sign-in page: "Continue with Google", an email field with "Email me a sign-in link", and "Try the demo". `Verify` reads `location.hash` token, POSTs it, then clears the hash.

- [ ] **Step 1: Write failing tests:**
  - `units.test.ts` (Review Focus 3): `toDisplay(fromDisplay(135, "lb"), "lb") === 135` for every integer 1–500 and every .5 step; `fromDisplay(135, "lb") === "61.235"`; `toDisplay("60.000","kg") === 60`.
  - `sentences.test.ts`: last 55 → today 57.5 kg gives `change.more_kg` with `amount: "2.5 kg"`; equal → `change.same`; no last → `change.first_time`; lb user sees `"5 lb"`.
  - `Verify.test.tsx`: posts the hash token and then `location.hash === ""`.
  - `SignIn.test.tsx`: the email submit shows "Check your email" without revealing whether the account exists.
  - e2e `auth.spec.ts`: sign in via a Mailpit-read link → onboarding → Today. Also run an axe scan on sign-in, onboarding and Today with zero violations.
- [ ] **Step 2:** Run `pnpm test` and `pnpm e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement, using the frontend-design skill for any screen the mockups don't show (onboarding, settings), within spec §10.
- [ ] **Step 4:** Run. Expected: PASS. Run `make gen-api`; CI fails if `schema.d.ts` differs from the generated file.
- [ ] **Step 5: Commit** `feat(web): design tokens, i18n, API client, app shell and sign-in`.

---

### Task 15: Logging a workout (phone)

**Files:**
- Create: `frontend/src/features/workout/{workoutMachine.ts,WorkoutScreen.tsx,LiftField.tsx,RestField.tsx,SetsSheet.tsx,NextUp.tsx,SwapSheet.tsx,FinishSummary.tsx,useWakeLock.ts,useRestTimer.ts}`, `frontend/src/features/today/TodayScreen.tsx`
- Test: `frontend/src/features/workout/workoutMachine.test.ts`, `frontend/src/features/workout/*.test.tsx`, `frontend/e2e/workout.spec.ts`

**Interfaces:**
- `workoutMachine.ts` is a pure reducer: `reduce(state: WorkoutState, event: WorkoutEvent, now: number) -> WorkoutState`.
  - State: `{sessionId, prepared: PreparedWorkout, cursor: {itemIndex, setIndex, side}, phase: "lift"|"rest"|"done", restEndsAt?: number, sets: Record<setId, LoggedSet>, plannedChanges: PlanChange[]}`.
  - Events:
    - `START`;
    - `ADJUST{field:"kg"|"reps"|"duration_s"|"distance_m", value}`;
    - `SET_DONE` (logs the set with `started_at`/`completed_at`, sets `restEndsAt = now + rest_s*1000`, phase `rest`; if the item is finished and there is no rest, it advances);
    - `REST_ADD_30` (+30 000 ms);
    - `REST_SKIP` and `REST_ELAPSED` (both set the previous set's `rest_taken_s = round((now − completed_at)/1000)` and go to `lift`);
    - `SET_PAIN{setId, value}`, `SET_NOTE`;
    - `SWAP{itemId, slug}`, `SKIP_ITEM`, `ADD_SET`, `REMOVE_SET`, `MOVE_ITEM`;
    - `FINISH`.
  - Warm-up sets come first when enabled. `each` sets alternate sides starting with `start_side` (default right). Every logged change emits a queue write (Task 16) through an injected `persist(set)` callback.
- Screens follow `phone-core-screens.html`:
  - The Lift field is dusk, with a big weight/reps line, a `describeChange` sentence and large +/− steppers (≥ 44 px) using `stepFor`.
  - The Rest field is mist, with a big countdown and "Then {{kg}} for {{reps}} reps".
  - `SetsSheet` has columns Set / Last time / Today; warm-ups are labelled "Warm-up".
  - `NextUp` is a tucked layer. One sand button: "Set done" during lift and "Skip rest" during rest, plus "+30 sec".
  - The pain 0–10 control is shown only with consent.
- The timer uses the absolute `restEndsAt`, so it survives backgrounding. At zero it calls `navigator.vibrate?.(200)`, plays a short WebAudio tone unless muted, and dispatches `REST_ELAPSED`. `useWakeLock` requests `navigator.wakeLock` while phase ≠ done and re-requests on `visibilitychange`.
- Finish: the session is marked `finished`, then `FinishSummary` shows `GET /sessions/{id}/summary` once synced, or "Will appear when you're back online". If the plan was changed during the session, it offers "Save these changes to your plan?", which sends ops to `PATCH /plans/{id}`.
- TodayScreen: today's workouts with predicted minutes, "Start", "Resume" when there is an active session, and "Start another workout". Empty state with no plan: "Create your first plan" / "Try the reference plan" (imports the fixture through `POST /plans/import`).

- [ ] **Step 1: Write failing reducer tests:**
  - `set_done starts rest with planned seconds`.
  - `+30 sec extends restEndsAt by 30000`.
  - `skip records actual rest_taken_s`: completed at t, skip at t+47 s → `rest_taken_s == 47`.
  - `warm-up comes before working sets`.
  - `each-side alternates starting right`: right 4 / left 3 → order R,L,R,L,R,L,R.
  - `swap keeps logged sets and changes slug for remaining`.
  - `finish with unlogged items marks them skipped`.
  - `no rest after last set of workout → done`.
- [ ] **Step 2: Write failing component tests:** the Lift field shows "2.5 kg more than last time"; the steppers have accessible names ("Increase weight"); the pain control is hidden without consent.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5: Write the e2e test** `workout.spec.ts`: sign in, import the reference plan, start the Monday workout, log 3 sets with one weight change, use +30 sec and Skip rest, finish, and see the summary. Then run axe on the Lift and Rest screens.
- [ ] **Step 6:** Run all. Expected: PASS.
- [ ] **Step 7: Commit** `feat(web): workout logging with rest timer, warm-ups and summary`.

---

### Task 16: Offline logging and sync

**Files:**
- Create: `frontend/src/offline/{db.ts,queue.ts,sync.ts,useOnline.ts,SyncBadge.tsx}`
- Modify: `frontend/vite.config.ts` (vite-plugin-pwa: `registerType: "autoUpdate"`, precache the app shell and fonts, `navigateFallback: "/index.html"`, deny `/api/` and `/media/` from navigation fallback; manifest name "GymTracker", theme `#1c2e46`, background `#fbfcfd`, icons 192/512 + maskable)
- Test: `frontend/src/offline/*.test.ts` (fake-indexeddb), `frontend/e2e/offline.spec.ts`

**Interfaces:**
- `db.ts` (idb): stores `prepared` (key `${planId}:${workoutId}`), `sessions` (by id), `sets` (by id, index `synced`) and `meta`.
- `queue.ts`: `saveSet(set: LoggedSet) -> Promise<void>` (sets `client_updated_at = Date.now()` ISO, `synced=false`), `saveSession(s)` and `pending() -> Promise<{sessions, sets}>`.
- `sync.ts`: `syncNow(): Promise<SyncResult>` posts pending items in batches of ≤ 500 and marks `accepted_ids` synced. Rejected `id_conflict` items get a new id and are re-queued once. `health_consent_required` drops pain locally. It runs on `online`, on app focus, every 30 s while pending, and after each `SET_DONE`. On network failure it backs off exponentially from 2 s to 5 min.
- Session ids and set ids are `crypto.randomUUID()`. Starting a workout offline works if `prepared` is cached; the Today screen pre-fetches and caches today's `prepare` on load.
- `SyncBadge` is shown in the field corner: "Saved on this phone, will sync" when pending, nothing when synced, and "Offline" when offline.

- [ ] **Step 1: Write failing tests:**
  - `saveSet then pending returns it`.
  - `syncNow marks accepted as synced`.
  - `failed network keeps items pending and backs off`.
  - `id_conflict re-queues with new id once`.
  - `retry of same batch is safe` (server mock counts unique ids).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Write the e2e test** `offline.spec.ts`: open Today (it caches prepare), `context.setOffline(true)`, start the workout, log 2 sets, see the "will sync" badge, reload the page while offline (the app shell loads from the service worker and the sets are still shown), go online, and the badge clears. `GET /api/v1/sessions/{id}` has 2 sets. Run against `vite preview` (service workers need the built app).
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): offline set logging with background sync`.

---

### Task 17: Plan editor (phone) and plan workspace (desktop), history and undo

**Files:**
- Create: `frontend/src/features/plan/{PlanList.tsx,PlanEditor.tsx,PlanWorkspace.tsx,WeekColumns.tsx,LibraryPanel.tsx,Inspector.tsx,ItemEditor.tsx,SetRows.tsx,ops.ts,usePlanMutation.ts,HistoryScreen.tsx,UndoConflict.tsx,MuscleFooter.tsx}`
- Test: `frontend/src/features/plan/*.test.ts(x)`, `frontend/e2e/plan.spec.ts`

**Interfaces:**
- `ops.ts` builds Task 8 ops from UI intents: `addWorkout`, `renameWorkout`, `addSection(name|null)`, `addExercise(sectionId, slug, index)`, `addGroup`, `updateSet(setId, fields)`, `addSet(itemId)` (copies the last set), `removeEntity(id)`, `move(id, parentId, index)` and `toggleWarmup(itemId, extraHeavy: boolean)`.
- `usePlanMutation(planId)` sends `PATCH` with `base_revision_id`. On 409 `plan_changed` it refetches, re-applies the intent once, and otherwise shows "This plan changed on another device. Reload to see the latest." It optimistically updates and shows the returned prediction.
- Phone (`PlanEditor`): workout tabs, then sections, then items. Each item opens `ItemEditor`, with sets (target type, reps range, weight, rest, side), warm-up toggle with "Add a heavier warm-up", progression (double/none, increment), seconds per rep, cues and protects. The live total time in the header is "About {{min}} min" (mockup "Plan editor" in `phone-key-screens.html`).
- Desktop (`PlanWorkspace` ≥ 1100 px) follows `desktop-workspace.html` Plan tab:
  - Left: `LibraryPanel` (search, muscle filter chips, drag or "Add").
  - Centre: `WeekColumns` (one column per workout with section headers and per-workout minutes).
  - Right: `Inspector` (the selected item's sets, rest, warm-up, last vs target, progression rule).
  - Footer: `MuscleFooter` (weekly sets per muscle from `prediction.sets_by_muscle`).
  - Keyboard: arrow keys move selection, `Delete` removes with undo toast, `Alt+↑/↓` moves.
- Plan-level fields: name, schedule (weekdays/rotation, weekday picker), start date, deload, substitutions table, notes (plain textarea, rendered as safe markdown with no raw HTML).
- `HistoryScreen` lists revisions ("You changed Friday · 2 min ago" style via i18n) with "Undo". If `conflicts` is non-empty, `UndoConflict` explains it and offers "Undo, keep newer edits" (`only_this`) or "Restore plan as it was before" (`restore_before`).

- [ ] **Step 1: Write failing tests:** `ops.test.ts` (`addSet copies last set with new id`, `toggleWarmup extra adds 80% × 6 step`, `move builds MoveOp`); `usePlanMutation.test.tsx` (409 triggers refetch and a single retry); `UndoConflict.test.tsx` (both options call the right mode).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Write the e2e test** `plan.spec.ts`:
  - Create a plan on desktop viewport, add two workouts, search "press" and add Bench Press, raise the sets from 3 to 4, and the workout minutes increase.
  - Open History and undo the set change, and the minutes return.
  - Phone viewport: edit rest via `ItemEditor`.
  - Axe on both layouts.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): plan editor, desktop plan workspace, history and undo`.

---

### Task 18: Exercises, exercise progress chart, settings and privacy pages

**Files:**
- Create: `frontend/src/features/exercises/{ExerciseList.tsx,ExerciseDetail.tsx,CustomExerciseForm.tsx}`, `frontend/src/components/charts/{LineChart.tsx,ChartTable.tsx,useChartScale.ts}`, `frontend/src/features/progress/{ProgressScreen.tsx,ExerciseProgress.tsx}`, `frontend/src/features/settings/{SettingsScreen.tsx,ConsentSection.tsx,ExportSection.tsx,DeleteAccount.tsx}`, `frontend/src/features/privacy/PrivacyPage.tsx`
- Test: `frontend/src/components/charts/LineChart.test.tsx`, `frontend/src/features/**/**.test.tsx`, `frontend/e2e/progress.spec.ts`

**Interfaces:**
- `LineChart({points: {x: Date, y: number, record?: boolean}[], yLabel, format}: Props)` is a hand-built SVG.
  - One dusk-blue line `--bar` 2 px, markers ≥ 8 px, personal records as sand dots with a 2 px paper ring, a recessive grid and a single y-axis.
  - Hover or focus crosshair with a tooltip of the exact value and date, keyboard navigable (←/→ across points).
  - Renders "No sessions yet" when empty.
  - A "Show as table" toggle renders `ChartTable`.
  - Follow the dataviz skill's checks for marks and accessibility.
- `ExerciseDetail`: images, cues, instructions, substitutions with reasons, and `ExerciseProgress`.
  - `ExerciseProgress` has a measure switch ("Heaviest set" / "Estimated max" / "Total lifted"; reps, time or distance for other measures) and a headline sentence comparing the latest to 8 weeks earlier ("10 kg more than in September").
  - Unilateral exercises have a left/right switch.
  - Set-by-set history follows, grouped by session.
- `ProgressScreen` (stage 1 basic): workouts done vs planned for 8 weeks (simple bars), the list of trained exercises with the latest value, and links to detail. The full dashboard is stage 4.
- Settings: units, time zone, increments per equipment, default seconds per rep and setup time; health-data consent on/off (withdrawing asks for confirmation and states that pain scores will be deleted); "Download my data"; "Delete my account" (type your email to confirm); sign out.
- `PrivacyPage` covers what is stored, why, the lawful basis (contract for the account, explicit consent for health data), retention, where it is hosted (Frankfurt, EU), and how to export or delete. The text is written in this task and reviewed in Task 21.

- [ ] **Step 1: Write failing tests:**
  - `LineChart` renders an `aria-label` with title, `role="img"`, a table toggle, and the empty state.
  - Record points have class `record`.
  - Keyboard ← → moves the tooltip.
  - `DeleteAccount` keeps its button disabled until the email matches.
  - `ConsentSection` withdraw shows the warning text.
  - `ExerciseProgress` for a bodyweight exercise shows reps, never "0 kg" (Review Focus 5).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Write the e2e test** `progress.spec.ts`: start a demo, open a main lift, the chart has ≥ 30 points, the table toggle works, axe passes; change units to lb and the stepper and chart labels show lb.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): exercise library, progress chart, settings and privacy`.

---

### Task 19: Security hardening and continuous checks

**Files:**
- Create: `backend/tests/security/{test_cross_user.py,test_route_inventory.py,test_headers.py,test_identity_tables_access.py}`, `.github/workflows/weekly-security.yml`, `.github/dependabot.yml`, `.gitleaks.toml`, `.semgrep.yml`, `docs/security/asvs-stage-1.md`
- Modify: `.github/workflows/ci.yml` (job `security`)

**Interfaces:**
- `test_route_inventory.py`: enumerates `app.routes` under `/api/v1`. Every route must be listed either in `PUBLIC_ROUTES` (health, auth/*, demo, the openapi docs disabled in prod) or have the `current_user` dependency. A new unlisted public route fails CI.
- `test_cross_user.py`: for every authenticated route with a path id (plans, revisions, sessions, exercises custom, summary, progress), user A creates the resource and user B calls GET, PATCH, PUT, DELETE and POST. The expected result is 404 (never 403, which leaks existence, and never 200), and A's row is unchanged afterwards. It is parametrised from the inventory so new routes are covered automatically.
- `test_headers.py`: hits the production Caddyfile via a compose-based check in CI's `docker` job (`deploy/smoke.sh --headers`). It asserts:
  - `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
  - `Strict-Transport-Security: max-age=31536000`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - The API also sets `Cache-Control: no-store` on `/api/v1/*`.
- `test_identity_tables_access.py`: greps `src/` and allows `auth_sessions`, `login_tokens`, `auth_identities` and `audit_log` only in `auth/`, `audit/`, `users/delete.py` and `demo/service.py`.
- Production: FastAPI docs and `openapi.json` are disabled when `environment == "prod"`.
- CI job `security` blocks merge:
  - `gitleaks detect`;
  - `uv run pip-audit`;
  - `pnpm audit --audit-level high`;
  - `semgrep --config p/python --config p/typescript --config p/owasp-top-ten --config .semgrep.yml --error`;
  - `trivy image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1` on both built images (in the `docker` job).
- `weekly-security.yml` (cron Mon 06:00 UTC + manual): the same audits on `main` plus Trivy on `ghcr.io/tiserrr/gymtracker-{api,web}:latest-deployed`. On failure it opens an issue labelled `security`.
- Dependabot: weekly for `uv`, `npm` (pnpm), `github-actions` and `docker`.
- `docs/security/asvs-stage-1.md`: the OWASP ASVS 5.0 level 2 checklist for the chapters Authentication, Session Management, Authorization, Validation and Business Logic, Web Frontend Security, API and Web Service, Security Logging and Error Handling, Data Protection, Secure Communication and Configuration. Each row is marked done, N/A or follow-up, with evidence (test name or file).

- [ ] **Step 1: Write failing tests:** the inventory and cross-user suites as above; `test_docs_disabled_in_prod`; `test_api_no_store_header`.
- [ ] **Step 2:** Run. Expected: FAIL (at least the prod docs and header checks).
- [ ] **Step 3:** Implement the fixes, workflows and configs.
- [ ] **Step 4:** Run `make check` and the security tools locally (`gitleaks`, `pip-audit`, `pnpm audit`, `semgrep`). Expected: clean.
- [ ] **Step 5: Commit** `feat(security): route inventory, cross-user suite, scans and weekly checks`.

---

### Task 20: Production images, VPS deployment and encrypted backups

**Files:**
- Create: `deploy/{api.Dockerfile,web.Dockerfile,docker-compose.yml,docker-compose.local.yml,Caddyfile,smoke.sh,remote-deploy.sh,backup.sh,restore-check.sh,pull-backups.sh,install-backup-pull.sh,README.md}`, `deploy/edge-site/gymtracker.caddy`, `deploy/systemd/gymtracker-backup.{service,timer}`, `.env.example`
- Modify: `.github/workflows/ci.yml` (jobs `e2e`, `docker`, `deploy`)
- Test: `deploy/tests/test_remote_deploy.sh` (bats-style, sourcing functions with `REMOTE_DEPLOY_SOURCE_ONLY=1`, as MealPlan does)

**Interfaces:**
- `api.Dockerfile`: multi-stage `python:3.13-slim`, `uv sync --frozen --no-dev`, non-root user `app` (uid 10001), read-only root filesystem compatible. The entrypoint runs `alembic upgrade head` (as owner URL), then `uvicorn gymtracker.main:create_app --factory --host 0.0.0.0 --port 8000 --workers 1 --proxy-headers --forwarded-allow-ips=${GT_TRUSTED_PROXY_CIDR}`. Healthcheck `GET /api/v1/health`.
- `web.Dockerfile`: builds the frontend with pnpm, then `caddy:2-alpine` serving `/srv` with the `Caddyfile`. Non-root.
- `Caddyfile` (app): `:80`.
  - Security headers as in Task 19 and `encode zstd gzip` for static files.
  - `/api/*` → `reverse_proxy api:8000` with `header_up X-Real-IP {client_ip}`.
  - `/media/*` → file server from the `media` volume, with long cache.
  - SPA fallback to `/index.html`; `/assets/*` immutable cache; `index.html` and `sw.js` with `no-cache`.
  - `trusted_proxies static {$EDGE_PROXY_IP}`, so `{client_ip}` is the real visitor only when the request came through the edge.
- `docker-compose.yml` (project `name: gymtracker`):
  - `postgres` (`pgvector/pgvector:pg17`, volume `pgdata`, initdb runs `roles.sql` with a generated app password);
  - `api`;
  - `web` (networks `default` + external `edge` with alias `gymtracker-web`);
  - `seed` (one-off profile `tools`: exercise seed with media into the `media` volume).
  - The default network uses subnet `172.30.77.0/24`. There are no `ports:`.
  - Every service has `read_only: true` where possible, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]` and memory limits (postgres 512 MB, api 384 MB, web 64 MB; revisit at stage 3).
- `edge-site/gymtracker.caddy`: `{$GT_DOMAIN} { reverse_proxy gymtracker-web:80 }`. The deploy job renders the domain from secret `GT_DOMAIN`.
- `remote-deploy.sh <sha>` follows MealPlan's script (GHCR token on stdin, full-SHA check, `image.env`, pull, `up -d`, swap and validate and reload the edge site with restore on failure, image cleanup keeping current and previous). It additionally writes `EDGE_PROXY_IP` to `/opt/gymtracker/edge.env`, from `docker inspect` of the edge Caddy container on network `edge`, before `up -d`. It never touches `/opt/mealplan` or other site files.
- CI:
  - `e2e` job: Playwright against API + `vite preview` + Mailpit + Postgres.
  - `docker` job: builds both images and runs Trivy, then `docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.local.yml up` + `smoke.sh --headers`. It pushes `ghcr.io/tiserrr/gymtracker-{api,web}:<sha>` on main.
  - `deploy` job: environment `production`, needs check/security/e2e/docker; secrets `DEPLOY_HOST`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` and `GT_DOMAIN`. It ends with `smoke.sh https://$GT_DOMAIN` for up to 2 minutes, then tags the images `latest-deployed`.
- `smoke.sh [--headers] <base_url>`: health 200, `/` serves HTML with the CSP header, `/api/v1/auth/me` returns 401 JSON, and `/media/` is reachable.
- `backup.sh`: as MealPlan's, piped through `age -r "$(cat /opt/gymtracker/backup-recipient.txt)"`, to `/var/backups/gymtracker/gymtracker-<UTC>.dump.age`, 14-day retention, never leaving partial files. Timer 03:30 (offset from MealPlan's 03:00).
- `pull-backups.sh` + `install-backup-pull.sh`: the Mac launchd agent pulls daily at 09:30 to `~/GymTrackerBackups/`, keeps 30 days and notifies on failure or when the newest dump is older than 2 days.
- `restore-check.sh <file.age>`: decrypts with the Mac's age identity (`~/.config/gymtracker/backup.key`), restores into a throwaway `pgvector/pgvector:pg17` container, prints row counts per table and removes the container.
- `deploy/README.md` runbook: first setup (owner steps marked **You**), deploying, rollback, backups and restore drill, and adding the Google client and SMTP settings to `/opt/gymtracker/.env`.

- [ ] **Step 1: Write failing tests:** `test_remote_deploy.sh` covers `refuses non-full SHA`, `restores previous site file when validate fails`, `never removes images of other repos` and `writes EDGE_PROXY_IP before up`, using stubbed `docker`.
- [ ] **Step 2:** Run `bash deploy/tests/test_remote_deploy.sh`. Expected: FAIL.
- [ ] **Step 3:** Implement the images, compose, Caddy, scripts and CI jobs.
- [ ] **Step 4:** Run locally `docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.local.yml up -d --build`, then `bash deploy/smoke.sh --headers http://localhost:8080` and the deploy tests. Expected: PASS. Then `bash deploy/restore-check.sh` on a locally made encrypted dump. Expected: row counts printed.
- [ ] **Step 5: Commit** `feat(deploy): images, compose, edge site, CI deploy and encrypted backups`.

---

### Task 21: Documentation, privacy assessment, stage security review and going live

**Files:**
- Create/Modify: `README.md`, `docs/adr/0002-single-process-rate-limits.md`, `docs/architecture.md` (Mermaid diagram), `docs/privacy/dpia.md`, `docs/security/asvs-stage-1.md` (finalise), `docs/licences.md` (finalise: free-exercise-db, Golos Text OFL, fonts and npm/py licences summary via `pip-licenses` and `license-checker`), `docs/going-live-stage-1.md`

**Interfaces:**
- README: what it is (two sentences), a screenshot of the Lift screen with demo data, the demo link placeholder `https://<domain>` filled at go-live, the architecture diagram, `make dev` quick start, how plans, ops and undo work (link ADR 0003), the security approach (link ASVS file), the roadmap (stages 2–4), and licences.
- `dpia.md`: the processing description, health data categories (pain scores; later heart rate and measurements), lawful bases, risks (cross-user leak, backup theft, agent misuse in stage 2) and their mitigations (with links to tests), retention, and residual risk.
- `going-live-stage-1.md` is the owner checklist; each item is marked **You** or **Claude**:
  - Done: GitHub repository `tiserrr/gymtracker` exists.
  - **You:** in the repo settings, protect `main` (require pull requests and passing `check`, `security`, `e2e` and `docker` jobs) and create the `production` environment.
  - **You:** DNS `A` record `gymtracker` → VPS.
  - **You:** choose an email provider with SMTP and a free tier, and verify the sending domain (SPF/DKIM).
  - **You:** create the Google OAuth client with redirect `https://<domain>/api/v1/auth/google/callback`.
  - **You:** generate the age key pair on the Mac (`age-keygen -o ~/.config/gymtracker/backup.key`).
  - **Claude:** server setup commands to review and run (`/opt/gymtracker`, `.env` mode 600, backup recipient, systemd timer).
  - **You:** deploy key and GitHub secrets.
  - **Claude:** first deploy and smoke test.
  - **You:** run the restore drill after the first nightly backup.
  - **You:** turn on the provider's backups if not already on.
- Stage close: run the full ASVS review. Fix any finding rated high before calling stage 1 done; record medium and low findings as follow-ups in `docs/superpowers/followups/2026-12-stage-1.md`.

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Run `make check && make e2e`, then a local production compose run with `smoke.sh --headers`. Expected: all green.
- [ ] **Step 3:** Do the ASVS walk-through and fix the high findings (each fix with its own test and commit).
- [ ] **Step 4:** Run the spec coverage check: tick every stage 1 item from spec §6 in `going-live-stage-1.md` with the task and test that proves it.
- [ ] **Step 5: Commit** `docs: README, architecture, DPIA, ASVS review and go-live checklist`.

---

## Notes for the executor

- Tasks 1–13 are backend-first and strictly ordered. Tasks 14–18 depend on the API (run `make gen-api` after any API change). Task 19 needs every route to exist. Task 20 can start after Task 14.
- Anything a step leaves open (component internals, query shapes, CSS) is the implementer's call within the spec and Global Constraints. Record any decision that a later stage depends on in an ADR.
