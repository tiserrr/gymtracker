# GymTracker

GymTracker is a strength-training planner and logger: you write a weekly plan, log each set at
the gym in a few seconds (even with no signal), and always see last time's weight and reps next
to today's. It is built so that people and their own AI agents, over MCP, can plan and adjust
training together, with every change to a plan visible and undoable. The agents' part is built and
switched off until it goes live.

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
  agent["The person's own AI agent<br/>(MCP, OAuth)"] -. "HTTPS /mcp, switched off for now" .-> edge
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
prescriptions), but it never changes by being overwritten. Every change, from the editor or from
an agent, is a list of small operations that name what they touch by id
("set the reps of set `s3` to 8–10", "move item `i7` to Friday"). Each save stores the
operations and a snapshot as a new revision, with who made it and when.

Undo reverses one revision's operations as a new revision, so later changes stay. If a later
change touched the same thing, you choose: undo anyway and keep the newer values, or restore the
plan exactly as it was before that change. History is never rewritten. Workouts already logged
keep the plan as it was when you did them.

Why this design, and the other options: [ADR 0003](docs/adr/0003-plans-as-documents.md).

## Agents

A person can let their own agent, such as Claude, into their account. GymTracker is the MCP server and
the OAuth authorization server; there are no API keys to copy around.

- **The person decides.** A page names the agent, where its answer goes, and three permissions that can be
  turned off one by one: read history, edit plans, log workouts. They can take one away or disconnect at any
  time, and it counts from the agent's next call.
- **Sixteen tools, a closed list.** They are thin adapters over the code the app itself uses, so an agent sees
  the figures of the screens and cannot get round their rules. None deletes a plan or a workout.
- **Every change to a plan has a reason and an Undo.** The app shows what an agent changed until the person
  has looked at it.
- **A coach that asks first.** The server hands the agent a guide: get to know the person, propose, and save only
  after a yes. What the person tells it is kept on a page they can read, change and clear.

How to connect one: [docs/agents/connect.md](docs/agents/connect.md). Bringing in a plan you have:
[docs/agents/import-your-plan.md](docs/agents/import-your-plan.md). Why it is built this way:
[ADR 0008](docs/adr/0008-authorization-server-library.md) and [ADR 0009](docs/adr/0009-mcp-server.md).

## Security and privacy

The app holds health data (pain scores), so it is built against OWASP ASVS 5.0 level 2:

- Two walls between users: the API checks ownership, and PostgreSQL row-level security
  (`FORCE`, with a database role that cannot bypass it) hides other users' rows. An automated
  suite calls every route with an id as a second user, and CI refuses a new route without one. The same
  for every tool of an agent.
- No passwords: emailed single-use links or Google. Session cookies are `HttpOnly`, `Secure`
  and `SameSite`; every change needs a CSRF token; strict Content Security Policy.
- Pain scores need separate, explicit consent; withdrawing it deletes them. Logs never hold
  health details or tokens. Everyone can export or delete all their data.
- Agents: OAuth 2.1 with PKCE, tokens for this server only, stored as hashes and looked up at every call,
  a new pair at each refresh, and an end to the whole sign-in when one is used twice. What an agent reads goes
  to the company behind it, and the app says so.
- Every change runs secret scanning, dependency audits, semgrep, Trivy image scans, the
  cross-user suite and the end-to-end tests; the same scans run weekly. The nightly database
  backups are encrypted on the server with a key only the owner's Mac holds; the hosting
  provider's own backups of the whole server are protected by the provider, not by us.

The full checklists with the test behind each line: [stage 1](docs/security/asvs-stage-1.md) and
[stage 2, agents](docs/security/asvs-stage-2.md).
Privacy assessment: [docs/privacy/dpia.md](docs/privacy/dpia.md). Running it in production:
[deploy/README.md](deploy/README.md).

## Roadmap

| Stage | What it adds | |
|---|---|---|
| 1. Usable at the gym | Accounts, exercise library, plan editor, workout logging with last-time recall, warm-ups, rest timer, time prediction, offline logging, Progress (strength, the wall, plates, compare, time, records and a page for each month), demo, deployment, CI | built ([checklist](docs/going-live-stage-1.md)) |
| 2. Agent connected | An MCP server with OAuth sign-in and per-connection permissions; agents edit plans with a required reason, shown in the app with one-tap undo; a coach that remembers what you told it | built, switched off until it goes live ([checklist](docs/going-live-stage-2.md)) |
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
