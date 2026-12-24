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
- Before every commit, `make check` must pass (once stage 1 Task 1 has created it).
- If the plan and the spec disagree, the spec wins. Stop and say so rather than guessing.

## Never

- Commit real user data, the owner's real training plan or health details, `.env` files, keys, the server address or the domain. The repo is public (`github.com/tiserrr/gymtracker`). Tests, fixtures and the demo use invented data.
- Bypass row-level security, or add an authenticated route without a cross-user test (stage 1 Task 19 enforces this).
- Let rehab content name a diagnosis, or suggest exercises when warning signs are present (spec §9.9).
- Touch `/opt/mealplan` or another app's files on the shared VPS (spec §16).
- Put health details or tokens in logs or the audit log.

## Layout

`backend/` Python 3.13 + FastAPI (uv). `frontend/` React + TypeScript PWA (pnpm). `deploy/` compose, Caddy and scripts. `fixtures/` invented reference data. `docs/` spec, plans, ADRs, privacy and security.
