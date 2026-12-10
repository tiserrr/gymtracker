# GymTracker

Strength-training planner and logger with a rehab knowledge base, usable by people and
by their own AI agents over MCP. Work in progress: stage 1 (usable at the gym).

## Develop

Requirements: Python 3.13 with [uv](https://docs.astral.sh/uv/), Node 22 (see `.nvmrc`)
with pnpm, Docker.

```sh
make dev     # database and mail catcher in Docker, API on :8000, web app on :5173
make check   # lint, type-check and test backend and frontend (what CI runs)
```

`make check` runs the backend tests against the dev PostgreSQL, so start it first with
`docker compose -f deploy/docker-compose.dev.yml up -d --wait` (or `make dev`). If the database
volume predates a change to its init scripts, reset it with `docker compose -f
deploy/docker-compose.dev.yml down -v`.

See `docs/` for the design spec, build plans and decision records.
