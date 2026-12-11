#!/usr/bin/env bash
# Nightly encrypted database backup on the server, run as `deploy` by gymtracker-backup.service.
#
# pg_dump (custom format) inside the postgres container, piped through `age` to the public key in
# /opt/gymtracker/backup-recipient.txt: the server never holds the key that decrypts its backups
# (that stays on the owner's Mac). The dump goes to a hidden .partial file and is renamed only
# when complete; dumps older than 14 days are deleted. Exits non-zero on any failure and never
# leaves a partial file behind.
set -euo pipefail
umask 027

BACKUP_DIR="${BACKUP_DIR:-/var/backups/gymtracker}"
APP_DIR="${APP_DIR:-/opt/gymtracker}"
RECIPIENT_FILE="${RECIPIENT_FILE:-$APP_DIR/backup-recipient.txt}"

recipient="$(cat "$RECIPIENT_FILE")"
[[ "$recipient" == age1* ]] || { echo "$RECIPIENT_FILE does not hold an age public key" >&2; exit 1; }

ts="$(date -u +%Y%m%dT%H%M%SZ)"
partial="$BACKUP_DIR/.gymtracker-$ts.dump.age.partial"
final="$BACKUP_DIR/gymtracker-$ts.dump.age"

mkdir -p "$BACKUP_DIR"
trap 'rm -f "$partial"' EXIT

cd "$APP_DIR"
# pipefail: a failing pg_dump fails the pipeline even though age succeeds.
docker compose --env-file .env --env-file image.env --env-file edge.env -f docker-compose.yml \
  exec -T postgres pg_dump -U postgres -Fc gymtracker |
  age -r "$recipient" >"$partial"
mv "$partial" "$final"
chmod 0640 "$final"
echo "Wrote $final"

find "$BACKUP_DIR" -maxdepth 1 -name 'gymtracker-*.dump.age' -mtime +14 -delete
find "$BACKUP_DIR" -maxdepth 1 -name '.gymtracker-*.dump.age.partial' -mtime +1 -delete
