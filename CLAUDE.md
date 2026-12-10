# GymTracker

Strength-training planner and logger with a rehab knowledge base, usable by people and by their own AI agents over MCP. It is also a public portfolio piece for AI-engineering roles, so code must be clear, hand-written and explainable (no LangChain or similar frameworks).

## Read first

- Spec (approved, the source of truth): `docs/superpowers/specs/2026-12-10-gymtracker-design.md`
- Build plans, one per stage: `docs/superpowers/plans/`. Work on the stage whose plan is not finished. Stage order: 1 usable at the gym, then 2 agents (MCP), then 3 rehab, then 4 full progress and Apple Watch.
- Approved visual design: `docs/design/mockups/*.html` (spec §10).
- Decisions: `docs/adr/`. Deferred items: `docs/superpowers/followups/`.

## How to work

- Follow the superpowers flow: plan task by task with `superpowers:subagent-driven-development` (or `superpowers:executing-plans`), TDD, then `superpowers:finishing-a-development-branch`. Use `superpowers:brainstorming` only for decisions the spec leaves open.
- Every UI change follows the approved design (dusk blue, mist rest state, sand accent `#d9c8b0`, Golos Text, one thing at a time on phone, multi-panel workspace on desktop). Use `frontend-design:frontend-design` for screens the mockups don't show, and the dataviz skill for charts.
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
