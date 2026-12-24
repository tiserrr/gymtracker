# GymTracker

GymTracker is a strength-training planner and logger: you write a weekly plan, log each set at
the gym in a few seconds (even with no signal), and always see last time's weight and reps next
to today's. It is built so that people and, from stage 2, their own AI agents over MCP can plan
and adjust training, with every change visible and undoable.

<img src="docs/images/lift-screen.png" alt="The Lift screen on a phone, dark: Barbell Squat, set 1 of 3, an iron plate reading Next plate 90 kg, 85 kg for 5 reps with minus and plus buttons, last time 80 × 5 and This beats it, then All sets and a white Set done button" width="320">

*The Lift screen of an invented account's second workout (invented data).*

**Try it:** `https://<domain>` (the link is filled in at go-live), then "Try the demo". Each
visitor gets a private copy of an invented account that is deleted after 24 hours.

## Architecture

One Python service (FastAPI) holds all the training rules, one PostgreSQL database keeps
everyone's data apart with row-level security, and a React web app installs as a PWA and logs
offline. In production three containers run on a VPS behind a shared edge web server.

```mermaid
flowchart LR
  pwa["React PWA<br/>+ offline queue (IndexedDB)"] -- "HTTPS /api/v1" --> edge["Edge Caddy<br/>TLS"]
  edge --> web["web: Caddy<br/>app + security headers"]
  web --> api["api: FastAPI<br/>one worker"]
  api --> db[("PostgreSQL<br/>row-level security")]
  db -- "nightly, age-encrypted" --> mac["Owner's Mac"]
  api --> ext["Google sign-in, email provider"]
```

More, with what each module owns: [docs/architecture.md](docs/architecture.md). Decisions:
[docs/adr/](docs/adr/).

## Quick start

Requirements: Python 3.13 with [uv](https://docs.astral.sh/uv/), Node 22 (see `.nvmrc`) with
pnpm, and Docker.

```sh
make dev     # database and mail catcher in Docker, API on :8000, web app on :5173
make check   # lint, type-check and test backend and frontend (what CI runs)
make e2e     # Playwright: sign-in, a full workout, offline then sync, plan editing, progress
```

Open http://localhost:5173 and choose "Try the demo", or sign in with any address: the link
arrives in the local mail catcher at http://localhost:8025.

`make check` runs the backend tests against the dev PostgreSQL, so start it first with
`docker compose -f deploy/docker-compose.dev.yml up -d --wait` (or `make dev`). If the database
volume predates a change to its init scripts, reset it with
`docker compose -f deploy/docker-compose.dev.yml down -v`.

## How plans, changes and undo work

A plan is one validated document (workouts, optional sections, exercises or supersets, and set
prescriptions), but it never changes by being overwritten. Every change, from the editor today
or from an agent in stage 2, is a list of small operations that name what they touch by id
("set the reps of set `s3` to 8–10", "move item `i7` to Friday"). Each save stores the
operations and a snapshot as a new revision, with who made it and when.

Undo reverses one revision's operations as a new revision, so later changes stay. If a later
change touched the same thing, you choose: undo anyway and keep the newer values, or restore the
plan exactly as it was before that change. History is never rewritten. Workouts already logged
keep the plan as it was when you did them.

Why this design, and the other options: [ADR 0003](docs/adr/0003-plans-as-documents.md).

## Security and privacy

The app holds health data (pain scores), so it is built against OWASP ASVS 5.0 level 2:

- Two walls between users: the API checks ownership, and PostgreSQL row-level security
  (`FORCE`, with a database role that cannot bypass it) hides other users' rows. An automated
  suite calls every route with an id as a second user, and CI refuses a new route without one.
- No passwords: emailed single-use links or Google. Session cookies are `HttpOnly`, `Secure`
  and `SameSite`; every change needs a CSRF token; strict Content Security Policy.
- Pain scores need separate, explicit consent; withdrawing it deletes them. Logs never hold
  health details or tokens. Everyone can export or delete all their data.
- Every change runs secret scanning, dependency audits, semgrep, Trivy image scans, the
  cross-user suite and the end-to-end tests; the same scans run weekly. The nightly database
  backups are encrypted on the server with a key only the owner's Mac holds; the hosting
  provider's own backups of the whole server are protected by the provider, not by us.

The full checklist with the test behind each line: [docs/security/asvs-stage-1.md](docs/security/asvs-stage-1.md).
Privacy assessment: [docs/privacy/dpia.md](docs/privacy/dpia.md). Running it in production:
[deploy/README.md](deploy/README.md).

## Roadmap

| Stage | What it adds | |
|---|---|---|
| 1. Usable at the gym | Accounts, exercise library, plan editor, workout logging with last-time recall, warm-ups, rest timer, time prediction, offline logging, Progress (strength, the wall, plates, compare, time, records and a page for each month), demo, deployment, CI | built; going live ([checklist](docs/going-live-stage-1.md)) |
| 2. Agent connected | An MCP server with OAuth sign-in and per-connection permissions; agents edit plans with a required reason, shown in the app with one-tap undo | next |
| 3. Rehab | Ten cited rehab guides and self-checks, hybrid search (pgvector + full text) in the app and over MCP, published search and safety evaluations | |
| 4. Body, pain and Apple Watch | Pain trends, Apple Health import split by plan section | |

The design spec is [docs/superpowers/specs/2026-12-10-gymtracker-design.md](docs/superpowers/specs/2026-12-10-gymtracker-design.md),
and each stage has a build plan in [docs/superpowers/plans/](docs/superpowers/plans/).

## Licences

Exercise data and pictures come from [free-exercise-db](https://github.com/yuhonas/free-exercise-db)
(Unlicense). The typeface is [Golos Text](https://github.com/googlefonts/golos-text) (SIL Open
Font License 1.1), self-hosted. Every dependency, image and tool, with its licence:
[docs/licences.md](docs/licences.md). GymTracker's own code has no licence file yet; until the
owner chooses one, all rights are reserved.
