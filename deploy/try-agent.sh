#!/usr/bin/env bash
# A throwaway GymTracker with agents switched on, for docs/agents/manual-tests.md (`make try-agent`).
# It has its own database and ports, so `make dev` is not disturbed. Ctrl-C stops it and deletes
# everything in it. Local values only: nothing here is a secret, and nothing leaves this computer.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=gymtracker-try-agent
WEB_PORT=5190
API_PORT=8110
DB_PORT=15440

if [ "$(node -p 'process.versions.node.split(".")[0]')" != "$(tr -d 'v\n' <.nvmrc | cut -d. -f1)" ]; then
  echo "This needs the Node version in .nvmrc. Run: source ~/.nvm/nvm.sh && nvm use" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Open Docker Desktop, wait until it says it is running, try again." >&2
  exit 1
fi
if [ ! -d frontend/node_modules ]; then
  echo "Run this once first: (cd frontend && pnpm install)" >&2
  exit 1
fi
if docker container inspect "$NAME" >/dev/null 2>&1; then
  echo "It seems to run already, in another terminal. If not: docker rm -f -v $NAME" >&2
  exit 1
fi

export GT_ENVIRONMENT=dev GT_AGENTS_ENABLED=true GT_EMAIL_BACKEND=console
export GT_SECRET_KEY=dev-only-not-a-secret
export GT_PUBLIC_URL="http://localhost:$WEB_PORT"
export GT_DATABASE_URL="postgresql://gymtracker_app:dev@localhost:$DB_PORT/gymtracker"
export GT_DATABASE_OWNER_URL="postgresql://gymtracker:dev@localhost:$DB_PORT/gymtracker"
export GT_E2E_API_PORT="$API_PORT" # where Vite's e2e mode finds the API

pids=()
stop() {
  set +e
  trap - EXIT
  trap '' INT TERM HUP # Ctrl-C twice, or a closed window, must not stop the clean-up
  echo "Stopping, and deleting the test data."
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  docker rm -f -v "$NAME" >/dev/null 2>&1 || true
  rm -f "$DATASET"
}
DATASET=$(mktemp)
trap stop EXIT
trap 'exit 130' INT TERM HUP

docker run -d --rm --name "$NAME" -p "127.0.0.1:$DB_PORT:5432" \
  -e POSTGRES_USER=gymtracker -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=gymtracker \
  -v "$PWD/backend/src/gymtracker/db/roles.sql:/docker-entrypoint-initdb.d/05-roles.sql:ro" \
  pgvector/pgvector:pg17 >/dev/null
# Over TCP: while the image sets itself up it answers only on its own socket.
for _ in $(seq 60); do
  docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U gymtracker -d gymtracker && break
  sleep 1
done

cd backend
uv run alembic upgrade head
# The whole library, but not its photos: they are 100 MB and this copy does not show them.
echo "Loading the exercises (needs the internet)."
curl -fsSL --retry 2 -o "$DATASET" "$(uv run python -c \
  'from gymtracker.exercises.seed import DATASET_URL; print(DATASET_URL)')"
uv run python -m gymtracker.exercises.seed --dataset "$DATASET"
uv run python scripts/try_agent_person.py
uv run uvicorn gymtracker.main:create_app --factory --port "$API_PORT" --log-level warning &
pids+=($!)
answers() {
  for _ in $(seq 60); do
    curl -fs "$1/api/v1/health" >/dev/null && return
    sleep 1
  done
  echo "It did not start: $1 does not answer." >&2
  exit 1
}
answers "http://localhost:$API_PORT" # first, or the web server complains that it is not there
cd ../frontend
node_modules/.bin/vite --mode e2e --port "$WEB_PORT" --strictPort &
pids+=($!)
answers "http://localhost:$WEB_PORT"
echo
echo "Ready: http://localhost:$WEB_PORT  (sign-in links are printed here; Ctrl-C stops it)"
echo "Somebody who has trained here for three months: trained@example.org"
echo "Somebody new: any other address that ends in @example.org"
wait
