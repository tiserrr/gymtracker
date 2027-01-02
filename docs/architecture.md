# Architecture

GymTracker is one Python service (FastAPI) with one PostgreSQL database, and a React web app
that installs as a PWA and keeps working offline. In production all of it runs in three
containers on the owner's VPS, behind a shared edge web server. Why this shape:
[ADR 0001](adr/0001-python-backend-react-pwa.md).

## In one picture

```mermaid
flowchart LR
  subgraph device["Phone or desktop browser"]
    ui["React PWA<br/>screens, i18n catalogues"]
    sw["Service worker<br/>app shell only"]
    idb[("IndexedDB<br/>sets not yet synced")]
    ui --- idb
    ui --- sw
  end

  subgraph vps["VPS in Frankfurt (shared with another app)"]
    edge["Edge Caddy<br/>/opt/edge: TLS, ports 80/443"]
    subgraph gt["compose project gymtracker"]
      web["web: Caddy<br/>built PWA, /media, security headers"]
      api["api: FastAPI, one uvicorn worker<br/>auth, plans, training rules, sync, progress, demo,<br/>agents: OAuth and MCP"]
      db[("postgres + pgvector<br/>row-level security")]
      media[("media volume<br/>exercise pictures")]
    end
    backup["nightly backup.sh<br/>pg_dump | age (public key)"]
  end

  agent["The person's own AI agent<br/>a company's server, or a program<br/>on their computer"]
  docs["The agent's website<br/>(its public document)"]
  google["Google sign-in<br/>(OpenID Connect)"]
  mail["Email provider<br/>(SMTP, sign-in links)"]
  mac["Owner's Mac<br/>pulls encrypted dumps,<br/>holds the private key"]
  ci["GitHub Actions<br/>check, security, e2e, docker, deploy"]
  ghcr["ghcr.io images"]

  ui -- "HTTPS /api/v1, cookie + X-CSRF-Token" --> edge
  edge -- "edge network, alias gymtracker-web" --> web
  web -- "/api/*, /mcp" --> api
  web --- media
  api -- "as gymtracker_app (no BYPASSRLS)" --> db
  agent -- "HTTPS /mcp, token the person approved<br/>(404 while agents are switched off)" --> edge
  api -- "who is asking? HTTPS, public addresses only" --> docs
  api --> google
  api --> mail
  db --> backup --> mac
  ci --> ghcr
  ci -- "SSH deploy key: remote-deploy.sh" --> gt
  ghcr --> gt
```

Only `web` joins the shared `edge` network; `api` and `postgres` sit on the app's own network
and publish no ports (spec §16). TLS ends at the edge Caddy. Details and commands:
[`deploy/README.md`](../deploy/README.md).

## Inside the API

`backend/src/gymtracker/` is split by what the code is about, not by layer:

| Module | What it owns |
|---|---|
| `auth/` | Emailed sign-in links, Google sign-in, sessions and their cookie, CSRF |
| `oauth/` | How agents sign in: who an agent is, the person's answer (`consent.py`), codes and tokens (`grants.py`), on the handlers of the official `mcp` package ([ADR 0008](adr/0008-authorization-server-library.md)). Built, and switched off until it goes live (`GT_AGENTS_ENABLED`, [checklist](going-live-stage-2.md)) |
| `mcp_server/` | Where connected agents call tools (`/mcp`): checking the token, limits, the one way from a tool to the data (`calls.py`), and a line per call for the person (`activity.py`) ([ADR 0009](adr/0009-mcp-server.md)). The seven tools that read (`tools_read.py`) are thin adapters over the modules below, so an agent gets the figures of the screens, and can find and read every plan of the person. What the person wrote about themselves comes with the profile. The coach's two (`tools_about.py`) give the guide an agent works by (`coaching_guide.md`) and save answers to About you. The six that change something (`tools_plan.py`) make plans, change them, swap an exercise and undo changes through the same operations as the editor, choose which plan the person follows, and add private exercises. The one that logs a workout the person told about (`tools_log.py`) sends it through the same `sync` as the phone. Switched off with `oauth/` |
| `agents/` | The Agents page: the person's connections, taking permissions away, disconnecting (through `oauth/grants.py`), and what the agents did, read from the lines `mcp_server/` leaves (`activity.py`). Switched off with `oauth/` |
| `users/` | Settings, terms, health-data consent, export, account deletion |
| `about/` | About you: what a person tells their coach, one short answer per topic, with the text an agent replaced, and the consent of its own for Pain and limits. Every change locks the person's row, so nothing newer is overwritten and nothing about limits slips in after a withdrawal. Agents reach it through `mcp_server/`. Its page is `frontend/src/features/about/`, which keeps nothing on the device. Reading and writing are switched off with `oauth/`; clearing, withdrawing and the export always work |
| `exercises/` | The library (seeded from free-exercise-db plus the exercises we wrote), search, custom exercises |
| `plans/` | The plan document, id-addressed operations, revisions and undo ([ADR 0003](adr/0003-plans-as-documents.md)), what a change did in words (`describe.py`), whether a plan is our sample plan (marked when it is loaded), which changes by agents the person has not looked at yet and what an undo really put back (`service.py`), time prediction for a plan |
| `training/` | Pure rules with no database: rounding to increments, warm-ups, estimated one-rep max, double progression, time prediction, weekly sets |
| `workouts/` | Preparing today's workout, offline sync (idempotent, newest edit wins; a finished workout stays finished, [ADR 0007](adr/0007-finished-stays-finished.md)), finishing and the summary. A workout an agent logged says so (`logged_by`), and that its times are made up (`times_known`) |
| `progress/` | Strength, Wall, Plates, Compare, Time, Records with a page for each past month, and Today's figures, all from one training log; per-exercise series; held lifts; plates and personal bests as pure rules (`plates.py`, `bests.py`) |
| `demo/` | Private demo copies with invented history, expiring after 24 hours |
| `audit/` | The append-only security log |
| `db/` | Engine, the per-request transaction that sets the user for row-level security, database roles |
| `ratelimit.py`, `clientip.py`, `body_limit.py`, `errors.py`, `request_log.py` | Cross-cutting: rate limits ([ADR 0002](adr/0002-single-process-rate-limits.md)), the trusted client address, body size cap, one error shape, no queries in the request log |

Every request that acts for a user opens one transaction and sets `app.user_id` for it alone
(`set_config(..., true)`), so PostgreSQL's row-level security applies on top of the
application's own checks. The shared exercise library (rows with no owner) is readable by
everyone but writable only by the owner role that seeds it (migration
`0006_shared_rows_read_only.py`). The training rules in `training/` are plain functions, tested on
their own, and shared by plans, sync, progress and the demo generator.

## Inside the web app

`frontend/src/` follows the screens: `features/today`, `workout` (Lift, Rest, All sets, Finish), `plan`
(editor, desktop workspace, history and undo), `exercises`, `progress`, `settings`, `privacy`,
`auth`. `api/` holds the typed client generated from the API's OpenAPI schema (`make gen-api`).
`offline/` is the IndexedDB queue and the sync loop: a set is saved on the device first, then
sent in batches with a client-generated id, so a retry never stores it twice; how a workout is
saved, sent, finished and deleted is on [its own page](how-workouts-are-saved.md). `components/charts`
holds the hand-built SVG charts, each with its table view. Design tokens live in one file,
`styles/tokens.css` (spec §10).

## How a set is logged offline

```mermaid
sequenceDiagram
  participant U as Person
  participant W as Web app
  participant Q as IndexedDB queue
  participant A as API /sync
  participant P as PostgreSQL
  U->>W: Set done
  W->>Q: save set (client id, updated_at)
  W-->>U: rest timer starts at once
  loop while something is pending and online
    W->>A: POST /api/v1/sync (up to 500 sets)
    A->>P: upsert per set id, newest updated_at wins, other users' ids refused
    A-->>W: accepted / conflicts
    W->>Q: mark synced or re-queue
  end
```

## Plates, bests and fixing a set

Added with the workout's redesign (spec redesign §4, §5; [ADR 0005](adr/0005-achievement-rules.md)).

- **Pure rules, twice.** Plates and personal bests are worked out from the log, never stored:
  `progress/plates.py` and `progress/bests.py` on the server, `lib/plates.ts` and `lib/bests.ts`
  on the phone. Both run every case in `fixtures/plate-cases.json`, so the two cannot drift
  apart. A correction or a deleted workout simply gives a new answer.
- **Sent with the workout.** The prepared workout carries each lift's marks (its start and its
  best on each side, its most reps), the user's totals (workouts, sets, weight lifted) and the
  last stacks of the Wall. With them the phone names the next plate on Lift and rewards a set
  on Rest and on Finish without signal (`features/workout/rewards.ts`). Once the server has every
  set, its own summary (`GET /api/v1/sessions/{id}/summary`) replaces the phone's figures.
- **Fixing a set.** Editing and removing a logged set are events of the same pure reducer
  (`SET_EDIT`, `SET_REMOVE`, `SET_RESTORE` for Undo), so they work after the workout too. A
  removed set stays on the phone marked removed and goes through the same queue with
  `deleted: true`; the server's newest-edit-wins rule handles the rest.
- **Two workouts without signal.** A finished workout is folded into the prepared workouts kept
  in IndexedDB (`offline/db.ts`): each record keeps the server's answer and, by session id, what
  each finished workout adds (each lift's working sets, the sets, the weight lifted and its
  stack). Reading applies the folds, so a workout counts once however often it is folded and a
  fixed one replaces its own fold. The next workout started offline therefore knows the plates
  already won. A fresh answer from the server replaces the record, and only the workouts it
  cannot count yet are folded in again.
- **Sounds made in the app.** The workout's sounds are synthesised with Web Audio from small
  recipes (`lib/sound/recipes.ts`, played by `lib/sound/player.ts`): no audio files. The
  choices (style, volume, which moments, mute, vibration) belong to the device and live in
  `localStorage` under `gt.sounds`, and stay when someone signs out. A sound is scheduled and
  never waits, so it cannot delay a tap. (What else the browser keeps, and whose it is:
  [how workouts are saved](how-workouts-are-saved.md#what-else-the-browser-keeps).)

## Connections

Every network connection the production system makes or accepts (ASVS 13.1.1). Nothing else is
allowed to reach the API or the database.

| From → to | Protocol | Authenticated by | Why |
|---|---|---|---|
| Browser → edge Caddy | HTTPS (TLS 1.2+), HSTS | session cookie + CSRF header for API writes | Everything the person does |
| edge Caddy → `web` | HTTP on the shared `edge` Docker network | nothing (network only; the edge's address is the only one whose forwarded addresses are believed) | Routing by host name |
| Agent (program or server) → edge Caddy | HTTPS | a token the person approved, in the `Authorization` header; never the session cookie | `/mcp`, and `/.well-known/oauth-*` and `/api/v1/oauth/*` to sign in. All 404 while `GT_AGENTS_ENABLED` is off |
| `web` → `api` | HTTP on the app network | nothing (network only) | `/api/*`, `/mcp`, `/.well-known/oauth-*` |
| `api` → `postgres` | PostgreSQL on the app network | role `gymtracker_app` and its password | Data; row-level security applies |
| `api` → Google | HTTPS | OAuth client id and secret | "Continue with Google" only |
| `api` → an agent's website | HTTPS, port 443, public addresses only, no redirects | nothing: a public document is read, at most 64 KiB in 5 seconds, and kept for a while | Knowing which agent is asking, for those that name themselves by an address ([ADR 0008](adr/0008-authorization-server-library.md)). Only with agents on |
| `api` → email provider | SMTP with STARTTLS (port 587) | SMTP user and password | Sign-in links |
| GitHub Actions → server | SSH as `deploy` | GymTracker's own deploy key, pinned host key | Deploys |
| server → ghcr.io | HTTPS | the deploy job's short-lived GitHub token | Pulling images |
| owner's Mac → server | SSH as `ubuntu` | the owner's key | Pulling encrypted backups |

## Logs

Where logs go and what they hold (ASVS 16.1.1, 16.2.3). Neither ever contains health details,
sign-in links or tokens (`.semgrep.yml` rule `gymtracker-no-secrets-or-health-in-logs`,
`test_token_not_in_logs`).

| Log | Where | What | Kept |
|---|---|---|---|
| Security log (`audit_log` table) | PostgreSQL, so also in the encrypted backups | sign-in, sign-out, consent given or withdrawn, export, account deleted, demo created, plan change undone or restored, other devices signed out; agent connected, given fewer permissions, disconnected, signed out, or a code or token of it used twice; plan made or changed by an agent, with the ids of the connection and the plan and the number of the revision; plan an agent made the followed one; About you updated by an agent, never which answer: when, which account id, a target id | Kept; on account deletion the entries lose the link to the person. The API's role can add entries but never change or delete them |
| Agent activity (`agent_activity`) | PostgreSQL | each tool call of a connected agent: which connection, which tool, when, whether it worked, an error code, and the plan revision or workout it made. Never what was sent or answered | 90 days, at most the newest 20,000 for one person |
| Plan history (`plan_revisions`) | PostgreSQL | every plan change: operations, snapshot, who and when | As long as the plan |
| API process log | the `api` container's standard output, kept by Docker on the server | uvicorn's request lines (client IP, method, path without its query, status), startup, refused requests by code and unexpected errors by type, both with the route's pattern only | At most three files of 10 MB, the oldest deleted first, and until the container is recreated (every deploy) |
| Failed release | `/opt/gymtracker/failed-release.log`, mode 0600 | the last 200 lines of the API process log of a version that did not start | Until the next good deploy |
| Web server log | the `web` container's standard output | Caddy start-up and trouble with an answer, without the query of the address (no request log) | As above |
| Database log | the `postgres` container's standard output | PostgreSQL's start-up, checkpoints and errors, never the values of a row it refused (`test_the_database_does_not_log_the_row_it_refuses`) | At most three files of 10 MB, the oldest deleted first |
| Backup job | `journalctl -u gymtracker-backup.service` on the server | start, finish, failures | systemd journal rotation |

## Decisions

- [0001](adr/0001-python-backend-react-pwa.md) Python backend with a React PWA
- [0002](adr/0002-single-process-rate-limits.md) In-memory rate limits in a single process
- [0003](adr/0003-plans-as-documents.md) Plans as validated documents, changed only through id-addressed ops
- [0004](adr/0004-record-markers-contrast.md) Personal-record markers: a ring that keeps the dot visible (colours since changed)
- [0005](adr/0005-achievement-rules.md) How plates, blocks and records are earned
- [0006](adr/0006-set-prefill-order.md) Where a set's starting figures come from
- [0007](adr/0007-finished-stays-finished.md) A finished workout stays finished until a person reopens it
- [0008](adr/0008-authorization-server-library.md) Agents sign in through the official `mcp` package, inside the API
- [0009](adr/0009-mcp-server.md) The MCP server: our own door in front of the official library
