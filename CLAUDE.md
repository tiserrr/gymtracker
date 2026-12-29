# GymTracker

Strength-training planner and logger with a rehab knowledge base, usable by people and by their own AI agents over MCP. It is also a public portfolio piece for AI-engineering roles, so code must be clear, hand-written and explainable (no LangChain or similar frameworks).

## Read first

- Spec (approved, the source of truth): `docs/superpowers/specs/2026-12-10-gymtracker-design.md`, and for looks, Today, the workout, Progress and achievements `docs/superpowers/specs/2026-12-16-redesign-design.md`, which wins where they differ
- Build plans, one per stage: `docs/superpowers/plans/`. Work on the stage whose plan is not finished. Stage order: 1 usable at the gym, then 2 agents (MCP), then 3 rehab, then 4 body, pain and Apple Watch. The redesign belongs to stage 1 and comes before stage 2: `2026-12-16-redesign-1` to `-5`, in order, one pull request each. Progress screens moved from stage 4 into it. The redesign is finished; `2026-12-24-exercise-library` comes next, then stage 2.
- Approved visual design: `docs/design/redesign/screens/*.jpg` (spec §10). `docs/design/archive/` is the old look.
- Decisions: `docs/adr/`. Deferred items: `docs/superpowers/followups/`.

## How to work

- Follow the superpowers flow: plan task by task with `superpowers:subagent-driven-development` (or `superpowers:executing-plans`), TDD, then `superpowers:finishing-a-development-branch`. Use `superpowers:brainstorming` only for decisions the spec leaves open.
- Every UI change follows the approved design (near-white and ink, dark workout, iron plates and blocks, brass `#E0BE52` only for what was earned, the device's own font with Golos Text only on plates, one thing at a time on phone, a workspace on desktop). Use `frontend-design:frontend-design` for screens the mockups don't show, and the dataviz skill for charts.
- Work on a branch and open a pull request to `main`. CI deploys from `main`.
- Checks (the Mac has 8 GB and is in use while you work):
  - Before every commit: lint, format and types of the side you changed (backend: `ruff check`, `ruff format --check`, `mypy`; frontend: `pnpm lint`, `pnpm typecheck`), and the tests of what you changed and of what uses it. A change to something shared (an existing table, sign-in, row-level security, test setup, dependencies) needs that whole side's tests.
  - Before every push or pull request: the full `make check` must pass once, on the final code. GitHub runs everything again, with the browser tests.
  - One test run at a time on this Mac, also across sessions: look first (`pgrep -fl 'pytest|vitest|playwright'`) and wait for another one to end. Run under `nice`, long runs in the background. No full browser runs here, only the spec files concerned.
  - When a run breaks for a reason outside the code (a port, a container), repeat only the part that failed and what had not run yet.
  - Say in the report what was run and what was not.
- If the plan and the spec disagree, the spec wins. Stop and say so rather than guessing.

## Splitting work into chats

The chat the owner opens leads the work. It plans, splits, checks and reports. For anything bigger than one small change:

1. **Plan first.** Ask what is unclear, write the plan, show pictures of new screens, and wait for the owner's yes before any code.
2. **Split it into tasks,** as many as the work needs. Each ends in something that works and can be checked alone, usually one commit. Show the owner the list: for each task the model that builds it, the model that reviews it, and why. A small fix stays in the chat it was asked in, as one task.
3. **Choose both models for each task before it starts,** the builder's and the reviewer's. Quality first, savings only where they make no real difference:
   - **Sonnet 5.6** (`claude-sonnet-5-6`): well described and not difficult, with a pattern in the code to follow. For example a screen that has an approved picture, texts, a simple route, documents.
   - **Opus 5.6** (`claude-opus-5-6`): complicated or risky. Sign-in, permissions, row-level security, health data, migrations of existing data, offline sync, training rules, unclear bugs. Always for the final review of the whole plan and for security checks.
   - **The reviewer** is never weaker than the builder. Opus reviews everything Opus built, and anything that touches the risky things above. Sonnet may review a simple Sonnet task.
   - In doubt, Opus. If a Sonnet task gets stuck or its review finds serious problems, Opus takes it over.
   - The leading chat runs on Opus: a chat cannot start one with a stronger model than its own. If it runs on something weaker, say so before splitting.
4. **One new chat for each task,** with the chosen model set when it is started (`start_session`), one after the other. Two at once only if they share no files, and still one test run at a time. The brief names the plan and the task, the files, the reviewer's model, the limits (checks, Docker, no push), and what done means. It says that this chat does only that task, and does not split it into more chats.
5. **The task chat** builds test first, has the change reviewed, commits locally, removes its own Docker containers with their volumes, writes `.superpowers/sdd/<plan>/handoff.md` for the next one (not committed), and stops.
6. **Every task has its own reviewer:** a fresh subagent with the chosen model, which did not write the code and gets the task, the plan and the diff, not the builder's opinion of it. The task chat checks each finding, fixes the real ones, and has serious fixes looked at again before it commits. The handoff says which model reviewed, what it found and what was done.
7. **The leading chat checks the result itself** (the diff, the tests that were run, the pictures) before it believes the report. It tells the owner in plain words what was built, and starts the next task on their yes. If the app does not let it start a chat, it offers a card to click.
8. **At the end:** the full check, a final review on Opus, a search of everything that would be pushed for personal data and secrets, then one pull request. Pushing needs the owner's yes, and merging is the owner's.

## Never

- Commit real user data, the owner's real training plan or health details, `.env` files, keys, the server address or the domain. The repo is public (`github.com/tiserrr/gymtracker`). Tests, fixtures and the demo use invented data.
- Bypass row-level security, or add an authenticated route without a cross-user test (stage 1 Task 19 enforces this).
- Let rehab content name a diagnosis, or suggest exercises when warning signs are present (spec §9.9).
- Touch `/opt/mealplan` or another app's files on the shared VPS (spec §16).
- Put health details or tokens in logs or the audit log.

## Layout

`backend/` Python 3.13 + FastAPI (uv). `frontend/` React + TypeScript PWA (pnpm). `deploy/` compose, Caddy and scripts. `fixtures/` invented reference data. `docs/` spec, plans, ADRs, privacy and security.
