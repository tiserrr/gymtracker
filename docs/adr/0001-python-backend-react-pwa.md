# 0001. Python backend with a React web app (PWA)

Date: 2026-12-10
Status: accepted (spec §7)

## Context

GymTracker is a training planner and logger with a rehab knowledge base. People use it
on a phone at the gym and on a desktop for planning, and their own AI agents use it
over MCP. It is also a public portfolio piece for AI-engineering roles, so the code
must be clear and explainable.

## Options considered

- **A. Python backend + React web app.** One Python service holds the training logic,
  the MCP server and the rehab search. The web app is React with TypeScript.
- **B. TypeScript everywhere (Next.js).** Fewest moving parts and the fastest to launch,
  but it shows less of the Python work that AI roles ask for.
- **C. TypeScript app + separate Python AI service.** Looks like a larger company's
  setup, but adds a second backend to run and keep in sync for no real gain here.

## Decision

Option A. Python is the main language of AI engineering roles. All rules live in one
place, so the web app, the agents and a future native app share one versioned REST API
under `/api/v1`. The client is an installable PWA for phone and desktop; a native app
was considered and deferred.

## Consequences

- Two toolchains (uv for Python, pnpm for the web app), both checked by one `make check`.
- The API contract is shared with the frontend through a generated client rather than
  shared code.
- One service and one database keep hosting simple on the existing VPS.
