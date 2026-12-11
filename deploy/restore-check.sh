#!/usr/bin/env bash
# Restore drill, on the owner's Mac: decrypts an encrypted dump with the Mac's age identity,
# restores it into a throwaway pgvector/pgvector:pg17 container, prints the row count of every
# table and removes the container.
#
#   bash deploy/restore-check.sh ~/GymTrackerBackups/gymtracker-<UTC>.dump.age
#
# Exits 1 if decryption or the restore fails, or the restored database has no tables.
# The decrypted dump only ever exists inside the pipe, never as a file.
set -euo pipefail

file="${1:?usage: restore-check.sh <gymtracker-*.dump.age>}"
identity="${AGE_IDENTITY:-$HOME/.config/gymtracker/backup.key}"
image=pgvector/pgvector:pg17
name="gymtracker-restore-check-$$"

[ -f "$file" ] || { echo "No such file: $file" >&2; exit 1; }
[ -f "$identity" ] || { echo "No age identity at $identity (see deploy/README.md, backups)" >&2; exit 1; }

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$name" -e POSTGRES_PASSWORD=restore-check -e POSTGRES_DB=gymtracker \
  "$image" >/dev/null

ready=0
for _ in $(seq 1 60); do
  if docker exec "$name" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; then
    # The image restarts once after its first init; require two successes in a row.
    sleep 1
    if docker exec "$name" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; then
      ready=1
      break
    fi
  fi
  sleep 1
done
[ "$ready" = 1 ] || { echo "Postgres did not become ready" >&2; exit 1; }

# The roles the dump refers to (owner and grants), without logins.
docker exec "$name" psql -q -U postgres -d gymtracker -v ON_ERROR_STOP=1 \
  -c 'CREATE ROLE gymtracker NOLOGIN BYPASSRLS' -c 'CREATE ROLE gymtracker_app NOLOGIN'

age -d -i "$identity" "$file" |
  docker exec -i "$name" pg_restore -U postgres -d gymtracker --exit-on-error

tables="$(docker exec "$name" psql -U postgres -d gymtracker -X -At -v ON_ERROR_STOP=1 \
  -c "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")"
[ -n "$tables" ] || { echo "FAIL: the restored database has no tables" >&2; exit 1; }

# As the superuser, so row-level security does not hide rows.
while IFS= read -r table; do
  n="$(docker exec "$name" psql -U postgres -d gymtracker -X -At -v ON_ERROR_STOP=1 \
    -c "SELECT count(*) FROM \"$table\"")"
  printf '%-32s %s\n' "$table" "$n"
done <<<"$tables"
echo "Restore check passed"
