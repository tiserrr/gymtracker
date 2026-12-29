# Developer entry points. `make check` is what CI runs and what must pass before every commit.
# Frontend targets expect Node 22 (see .nvmrc): `source ~/.nvm/nvm.sh && nvm use`.

COMPOSE_DEV := docker compose -f deploy/docker-compose.dev.yml

# Throwaway local-only values; the dev database holds invented data and is never exposed.
DEV_ENV := GT_ENVIRONMENT=dev \
	GT_DATABASE_URL=postgresql://gymtracker_app:dev@localhost:5432/gymtracker \
	GT_DATABASE_OWNER_URL=postgresql://gymtracker:dev@localhost:5432/gymtracker \
	GT_PUBLIC_URL=http://localhost:5173 \
	GT_SECRET_KEY=dev-only-not-a-secret \
	GT_EMAIL_BACKEND=console

.PHONY: dev try-agent check migrate-roundtrip e2e gen-api backend-check frontend-check

# Database and mail catcher in Docker, API on :8000, Vite on :5173 proxying /api.
dev:
	$(COMPOSE_DEV) up -d --wait
	cd backend && $(DEV_ENV) uv run alembic upgrade head
	@trap 'kill 0' INT TERM EXIT; \
	(cd backend && $(DEV_ENV) uv run uvicorn gymtracker.main:create_app --factory --reload --port 8000) & \
	(cd frontend && pnpm dev) & \
	wait

# A throwaway copy with agents switched on, to try with your own agent (docs/agents/manual-tests.md).
# Ctrl-C stops it and deletes its data.
try-agent:
	@deploy/try-agent.sh

# The backend tests need the dev database: run `docker compose -f deploy/docker-compose.dev.yml up -d --wait`
# (or `make dev`) first. CI provides the same database as a service container.
check: backend-check frontend-check

backend-check:
	cd backend && uv run ruff check .
	cd backend && uv run ruff format --check .
	cd backend && uv run mypy
	cd backend && uv run pytest --cov=gymtracker --cov-branch --cov-report=json --cov-report=term --cov-fail-under=84
	cd backend && uv run python scripts/check_full_coverage.py

frontend-check:
	cd frontend && pnpm lint
	cd frontend && pnpm typecheck
	cd frontend && pnpm test --coverage

# Playwright starts the API (port 8100, mail to Mailpit) and Vite (port 5180) itself.
# First time only: `cd frontend && pnpm exec playwright install chromium`.
e2e:
	$(COMPOSE_DEV) up -d --wait
	cd frontend && pnpm e2e

# Frontend API types from the backend's OpenAPI schema (no server needed). The result is
# committed; CI regenerates it and fails if it differs.
gen-api:
	cd backend && uv run python -m gymtracker.export_openapi > ../frontend/openapi.json
	cd frontend && pnpm exec openapi-typescript openapi.json -o src/api/schema.d.ts && rm openapi.json

# Migration round trip used while developing migrations (not part of `make check`).
migrate-roundtrip:
	cd backend && $(DEV_ENV) uv run alembic downgrade base && $(DEV_ENV) uv run alembic upgrade head
