#!/usr/bin/env bash
# Mac-side pull of the server's nightly encrypted dumps, run daily by the launchd agent that
# install-backup-pull.sh installs. Copies new dumps over SSH into ~/GymTrackerBackups/, then
# deletes local dumps older than 30 days. Shows a macOS notification and exits 1 when the pull
# fails or the newest dump is older than 2 days. Logs to pull.log in the backup folder.
#
# BACKUP_SOURCE is the server's backup folder as an rsync source, e.g.
# <user>@<server>:/var/backups/gymtracker/ (set by install-backup-pull.sh; never in the repo).
set -uo pipefail

BACKUP_SOURCE="${BACKUP_SOURCE:?set BACKUP_SOURCE, e.g. user@server:/var/backups/gymtracker/}"
BACKUP_DEST="${BACKUP_DEST:-$HOME/GymTrackerBackups/}"
BACKUP_DEST="${BACKUP_DEST%/}/"
log="${BACKUP_DEST}pull.log"

mkdir -p "$BACKUP_DEST"
chmod 700 "$BACKUP_DEST"

STALE=0
run() {
  rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=30" \
    --include='gymtracker-*.dump.age' --exclude='*' "$BACKUP_SOURCE" "$BACKUP_DEST" || return 1
  # A pull that succeeds but brings nothing recent means the server stopped dumping. Fail
  # before pruning, so the old copies are kept.
  if [ -z "$(find "$BACKUP_DEST" -maxdepth 1 -name 'gymtracker-*.dump.age' -mtime -2 -print -quit)" ]; then
    echo "newest dump is older than 2 days (or there is none)"
    STALE=1
    return 1
  fi
  find "$BACKUP_DEST" -maxdepth 1 -name 'gymtracker-*.dump.age' -mtime +30 -delete
}

echo "$(date '+%F %T') pull start" >>"$log"
if run >>"$log" 2>&1; then
  echo "$(date '+%F %T') pull ok" >>"$log"
else
  echo "$(date '+%F %T') pull FAILED" >>"$log"
  msg="Backup pull failed"
  [ "$STALE" = 0 ] || msg="GymTracker backups are stale"
  osascript -e "display notification \"$msg\" with title \"GymTracker\"" >/dev/null 2>&1 || true
  exit 1
fi
