# GymTracker

Strength-training planner and logger with a rehab knowledge base, usable by people and by their own AI agents over MCP. It is also a public portfolio piece for AI-engineering roles, so code must be clear, hand-written and explainable (no LangChain or similar frameworks).

## Read first

- Spec (approved, the source of truth): `docs/superpowers/specs/2026-12-10-gymtracker-design.md`, and for looks, Today, the workout, Progress and achievements `docs/superpowers/specs/2026-12-16-redesign-design.md`, which wins where they differ
- Build plans: `docs/superpowers/plans/`. Stage 1 (usable at the gym, with the redesign) and the exercise library are done. Now stage 2, agents (MCP). Then 3 rehab, 4 body, pain and Apple Watch.
- Approved visual design: `docs/design/redesign/screens/*.jpg` (spec §10). `docs/design/archive/` is the old look.
- Decisions: `docs/adr/`. Deferred items: `docs/superpowers/followups/`.

## Commands

`<root>` is the full path of your checkout. `<ports>` are the variables of your own containers, typed out in the command, for example `GT_TEST_DB_PORT=25432 GT_TEST_SMTP_PORT=21025 GT_TEST_MAILPIT_PORT=28025`: `GT_TEST_*` for pytest and `make check`, `GT_E2E_*` for `pnpm e2e` (see Docker).

```bash
# Once in a new worktree
cd <root>/backend && uv sync --frozen
source ~/.nvm/nvm.sh && cd <root>/frontend && nvm use && pnpm install --frozen-lockfile

# Backend
cd <root>/backend && uv run ruff check . && uv run ruff format --check .
cd <root>/backend && nice uv run mypy
cd <root>/backend && <ports> nice uv run pytest tests/<file>
cd <root>/backend && <ports> lockf -k /tmp/gymtracker-tests.lock nice uv run pytest   # the whole side

# Frontend: always Node 22, with an older one the tests silently do not run
source ~/.nvm/nvm.sh && cd <root>/frontend && nvm use && pnpm lint && pnpm typecheck
source ~/.nvm/nvm.sh && cd <root>/frontend && nvm use && nice pnpm test src/<file> --maxWorkers=2
source ~/.nvm/nvm.sh && cd <root>/frontend && nvm use && lockf -k /tmp/gymtracker-tests.lock nice pnpm test   # the whole side
source ~/.nvm/nvm.sh && cd <root>/frontend && nvm use && <ports> lockf -k /tmp/gymtracker-tests.lock nice pnpm e2e <file> --no-deps --workers=2

# After changing a route or its models. Commit the result, GitHub fails without it
source ~/.nvm/nvm.sh && cd <root> && nvm use && make gen-api

# Everything
source ~/.nvm/nvm.sh && cd <root> && nvm use && <ports> lockf -k /tmp/gymtracker-tests.lock nice make check
```

- Heavy runs go through the lock, also in a form not shown here: more than about ten test files at once, a whole side's tests, `make check` and every browser test. It lets one of them at a time use this Mac (8 GB, in use while you work), across all chats, and waits its turn. It covers only the one program after it: folder, Node and ports come before `lockf`, and each heavy command after `&&` needs its own.
- A few test files (up to about ten), lint and types do not wait: run them at once, also beside another chat's heavy run, with `nice` and one at a time in your own chat. Every backend run rebuilds its database: use your own containers, and never start a backend test while another run on the same ports is going, your own `make check` and your subagents' runs included.
- Run what uses the lock in the background, because the wait can be long. Do not pipe any test run (`| tail` hides a failure): write to a file and read its end.
- Do not run `prettier --write`: the project does not use its defaults.
- If you stop your own run, check that its tests stopped too. Never stop another chat's run.

## Checks

These replace what older plans and the Makefile say about when to run `make check` and `make e2e`.

- Before every commit: lint, format and types of the side you changed, and the tests of what you changed and of what uses it. A change to something shared (an existing table, sign-in, row-level security, test setup, dependencies) needs that whole side's tests.
- Before every push: `make check` once, on the commit that is pushed. Not needed when only `docs/`, `README.md` or `CLAUDE.md` changed. GitHub runs everything again, with the browser tests.
- Browser tests: only the spec files concerned, never the full run on this Mac. Always with `--no-deps`: without it some files start nearly all the others.
- When a port or a container breaks a run, repeat that whole step of `make check` and the steps after it, not the ones before.
- A test that fails now and then is a fault: report it, do not just repeat it.
- A test run counts only if its output says how many tests passed. Show evidence: for each check the command and its result line. Say what was not run.

## Docker

- Each task has its own containers, named after it, on ports below 49152, and removes them with their volumes at the end. The database starts with the same init scripts as in `deploy/docker-compose.dev.yml`.
- Backend tests find them through `GT_TEST_DB_PORT`, `GT_TEST_SMTP_PORT` and `GT_TEST_MAILPIT_PORT`, browser tests through `GT_E2E_DB_PORT`, `GT_E2E_SMTP_PORT` and `GT_E2E_MAILPIT_PORT`. Without these they use the owner's `gymtracker-dev`.
- Do not use `make dev` or `make e2e`, which start `gymtracker-dev`. Never `prune`, and never start, reset or remove `gymtracker-dev` or any container you did not start.

## How to work

- Decisions the spec leaves open: `superpowers:brainstorming`. Plans: `superpowers:writing-plans`. Code: `superpowers:test-driven-development`. "Who does what" below replaces `subagent-driven-development`, `executing-plans` and `finishing-a-development-branch`, also where a plan's header names them.
- If the plan and the spec disagree, the spec wins. Stop and say so rather than guessing.
- Every UI change follows the approved design: near-white and ink, dark workout, iron plates and blocks, brass `#E0BE52` only for what was earned, the device's own font with Golos Text only on plates, one thing at a time on phone, a workspace on desktop. Use `frontend-design:frontend-design` for screens the mockups don't show, and the dataviz skill for charts.

## Pushing

- Work on a branch. Nobody pushes or opens a pull request without the owner's own yes. A yes passed on by another chat does not count for a push, a deletion or the server.
- Merging is the owner's: a merge to `main` deploys.
- Before every push, search everything that would leave (files, commit messages, authors) for personal data and secrets, with `gitleaks` too, and tell the owner the result.
- Name the branch: `git push origin HEAD:refs/heads/<branch>`. Never push to `main`, even if git suggests it.

## Who does what

Work bigger than one small change is split into tasks, one chat for each. Your role, the first that fits:

- You are a subagent: do only what you were asked. A reviewer changes no files, commits nothing and starts no agents.
- Your first message is a brief for one task, from another chat, a card or pasted by the owner: you build, as below.
- Otherwise you lead. Read `docs/leading-work.md` before you plan or split anything. A small fix you do yourself: test first, the checks above, and a fresh reviewer (Opus if it touches sign-in, permissions, row-level security, health data or migrations).

After your conversation was summarized, read your brief or `docs/leading-work.md` again before going on.

A building chat:

1. Checks with `git log` that it starts from the commit the brief names. Reads the brief, the plan, the design and the handoff, and compares them before writing code. If something is missing or they disagree, it sends the question to the leading chat, notes it in the handoff and ends its turn. It does not guess and does not wait in a loop. With no leading chat, it asks the owner.
2. Does only its task, and writes the code itself, test first. It starts no other chats.
3. Commits locally, then has everything since the starting commit reviewed by a fresh subagent on the model the brief names. The reviewer gets the task, the plan, the design and the commits, not the builder's opinion of them. It reports what is wrong, unsafe, untested, missing from the plan, different from the approved design, or too hard to explain, and skips matters of taste. The builder checks each finding and fixes the real ones in a further commit. Serious fixes are reviewed again.
4. Texts and documents need no reviewer, unless they are about health, privacy or security, tell an agent what to do (`mcp_server/`, `CLAUDE.md`, `docs/leading-work.md`), or are steps for the server.
5. Writes the handoff at the path the brief gives (never committed): what was built, choices made, open points, which model reviewed, what it found and what was done, which checks were run and which were not. Then it stops.

## Never

- Commit real user data, the owner's real training plan or health details, `.env` files, keys, the server address or the domain. The repo is public (`github.com/tiserrr/gymtracker`). Tests, fixtures and the demo use invented data.
- Bypass row-level security, or add an authenticated route without a cross-user test (stage 1 Task 19 enforces this).
- Let rehab content name a diagnosis, or suggest exercises when warning signs are present (spec §9.9).
- Touch `/opt/mealplan` or another app's files on the shared VPS (spec §16).
- Put health details or tokens in logs or the audit log.
