# GymTracker

Strength-training planner and logger with a rehab knowledge base, usable by people and by their own AI agents over MCP. It is also a public portfolio piece for AI-engineering roles, so code must be clear, hand-written and explainable (no LangChain or similar frameworks).

## Read first

- Spec (approved, the source of truth): `docs/superpowers/specs/2026-12-10-gymtracker-design.md`, and for looks, Today, the workout, Progress and achievements `docs/superpowers/specs/2026-12-16-redesign-design.md`, which wins where they differ
- Build plans, one per stage: `docs/superpowers/plans/`. Work on the stage whose plan is not finished. Stage order: 1 usable at the gym, then 2 agents (MCP), then 3 rehab, then 4 body, pain and Apple Watch. The redesign belongs to stage 1 and comes before stage 2: `2026-12-16-redesign-1` to `-5`, in order, one pull request each. Progress screens moved from stage 4 into it. The redesign is finished; `2026-12-24-exercise-library` comes next, then stage 2.
- Approved visual design: `docs/design/redesign/screens/*.jpg` (spec §10). `docs/design/archive/` is the old look.
- Decisions: `docs/adr/`. Deferred items: `docs/superpowers/followups/`.

## How to work

- Decisions the spec leaves open: `superpowers:brainstorming`. Plans: `superpowers:writing-plans`. Code: `superpowers:test-driven-development`. "Who does what" below replaces `subagent-driven-development`, `executing-plans` and `finishing-a-development-branch`, also where a plan's header names them.
- Every UI change follows the approved design (near-white and ink, dark workout, iron plates and blocks, brass `#E0BE52` only for what was earned, the device's own font with Golos Text only on plates, one thing at a time on phone, a workspace on desktop). Use `frontend-design:frontend-design` for screens the mockups don't show, and the dataviz skill for charts.
- Work on a branch. **Nobody pushes or opens a pull request without the owner's own yes.** Merging is the owner's: CI deploys from `main`. A yes passed on by another chat does not count for a push, a deletion or the server.
- Before every push, search everything that would leave (files, commit messages, authors) for personal data and secrets, with `gitleaks` too, and tell the owner the result. Name the branch: `git push origin HEAD:refs/heads/<branch>`. Never push to `main`, even if git suggests it.
- Checks (the Mac has 8 GB and is in use while you work). They replace what older plans and the Makefile say about when to run `make check` and `make e2e`:
  - Before every commit: lint, format and types of the side you changed, and the tests of what you changed and of what uses it. In `backend/`: `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy`, `uv run pytest <files>`. In `frontend/`: `pnpm lint`, `pnpm typecheck`, `pnpm test <files>`. No `prettier --write`: the project does not use its defaults. A change to something shared (an existing table, sign-in, row-level security, test setup, dependencies) needs that whole side's tests.
  - After changing a route or its models: `make gen-api`, and commit the result.
  - Before every push: the full `make check` once, on the commit that is pushed. Not needed when only `docs/`, `README.md` or `CLAUDE.md` changed. GitHub runs everything again, with the browser tests.
  - One heavy run at a time on this Mac, across all chats: every test run, `mypy` and `make check` goes through a lock that waits its turn. The lock covers only the one program after it, so folder, Node and ports come first and `lockf` last, again before each heavy command:
    - `cd <full path>/backend && GT_TEST_DB_PORT=<port> lockf -k /tmp/gymtracker-tests.lock nice uv run pytest <files>`
    - `source ~/.nvm/nvm.sh && cd <full path>/frontend && nvm use && lockf -k /tmp/gymtracker-tests.lock nice pnpm test <files>`
  - Always run these in the background, because the wait can be long. No pipe after them (`| tail` hides a failure): write to a file and read its end. If you stop your own run, check that its tests stopped too. Never stop another chat's run.
  - Browser tests: never the full run here, only the spec files concerned, with `--no-deps --workers=2`.
  - Frontend commands need Node 22 (`source ~/.nvm/nvm.sh && nvm use`, in the same command). A run counts only if it says how many tests passed.
  - When a port or a container breaks a run, repeat that whole step of `make check` and the steps after it, not the ones before. A test that fails now and then is a fault: report it, do not just repeat it.
  - Say in the report what was run and what was not.
- Docker: own containers for each task, named after it, on ports below 49152, removed with their volumes at the end. The database starts with the same init scripts as in `deploy/docker-compose.dev.yml`. Point backend tests at your containers with `GT_TEST_DB_PORT`, `GT_TEST_SMTP_PORT` and `GT_TEST_MAILPIT_PORT`, and browser tests with `GT_E2E_DB_PORT`, `GT_E2E_SMTP_PORT` and `GT_E2E_MAILPIT_PORT`: without these they use the owner's `gymtracker-dev`. `make dev` and `make e2e` start that one, so do not use them. Never `prune`, and never start, reset or remove `gymtracker-dev` or any container you did not start.
- If the plan and the spec disagree, the spec wins. Stop and say so rather than guessing.

## Who does what

Work bigger than one small change is split into tasks, one chat for each. Your role, the first that fits:

- **You are a subagent:** do only what you were asked. A reviewer changes no files, commits nothing and starts no agents.
- **Your first message is a brief for one task,** from another chat, a card or pasted by the owner: you build, as below.
- **Otherwise you lead.** Read `docs/leading-work.md` before you plan or split anything. A small fix you do yourself: test first, the checks above, and a fresh reviewer (Opus if it touches sign-in, permissions, row-level security, health data or migrations).

After your conversation was summarized, read your brief or `docs/leading-work.md` again before going on.

A building chat:

1. Checks with `git log` that it starts from the commit the brief names. Reads the brief, the plan, the design and the handoff, and compares them before writing code. If something is missing or they disagree, it sends the question to the leading chat, notes it in the handoff and ends its turn. It does not guess and does not wait in a loop. With no leading chat, it asks the owner.
2. Does only its task, and writes the code itself, test first. It starts no other chats.
3. Commits locally, then has everything since the starting commit reviewed by a fresh subagent on the model the brief names. The reviewer gets the task, the plan, the design and the commits, not the builder's opinion of them. The builder checks each finding and fixes the real ones in a further commit. Serious fixes are reviewed again.
4. Texts and documents need no reviewer, unless they are about health, privacy or security, tell an agent what to do (`mcp_server/`, `CLAUDE.md`, `docs/leading-work.md`), or are steps for the server.
5. Writes the handoff at the path the brief gives (never committed): what was built, choices made, open points, which model reviewed, what it found and what was done, which checks were run and which were not. Then it stops.

## Never

- Commit real user data, the owner's real training plan or health details, `.env` files, keys, the server address or the domain. The repo is public (`github.com/tiserrr/gymtracker`). Tests, fixtures and the demo use invented data.
- Bypass row-level security, or add an authenticated route without a cross-user test (stage 1 Task 19 enforces this).
- Let rehab content name a diagnosis, or suggest exercises when warning signs are present (spec §9.9).
- Touch `/opt/mealplan` or another app's files on the shared VPS (spec §16).
- Put health details or tokens in logs or the audit log.

## Layout

`backend/` Python 3.13 + FastAPI (uv). `frontend/` React + TypeScript PWA (pnpm). `deploy/` compose, Caddy and scripts. `fixtures/` invented reference data. `docs/` spec, plans, ADRs, privacy and security.
