#!/bin/sh
# Mirexa backup: consistent SQLite snapshot + encrypted blobs -> one tar.gz.
#
# Usage:
#   systemd deployment (primary; run from cron as the mirexa user):
#     DATA_DIR=/var/lib/mirexa/data MIREXA_BACKUP_DIR=/var/backups/mirexa \
#       sh /opt/mirexa/server/scripts/backup.sh
#   Docker alternative (from the host):
#     docker exec mirexa-server sh /app/scripts/backup.sh
#     # tarballs land in ./backups/ next to docker-compose.yml
#   Locally:
#     DATA_DIR=./data MIREXA_BACKUP_DIR=./backups sh scripts/backup.sh
#
# Env:
#   DATA_DIR           data directory containing mirexa.db and blobs/
#                      (default: /app/data in Docker, else ./data)
#   MIREXA_BACKUP_DIR  where tarballs are written (default: $DATA_DIR/backups)
#   MIREXA_BACKUP_KEEP how many tarballs to keep (default: 14)
#   MIREXA_BACKUP_REMOTE  optional rsync destination for off-server copy,
#                      e.g. user@backup-host:/srv/mirexa-backups/
#                      (SSH keys must already be set up; no credentials here)
#
# NOTE: backups contain ENCRYPTED blobs. They are useless without
# MIREXA_ENCRYPTION_KEY — keep a copy of that key somewhere separate and safe.
set -eu

DATA_DIR="${DATA_DIR:-/app/data}"
[ -d "$DATA_DIR" ] || DATA_DIR="./data"
BACKUP_DIR="${MIREXA_BACKUP_DIR:-$DATA_DIR/backups}"
KEEP="${MIREXA_BACKUP_KEEP:-14}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# --- Consistent SQLite snapshot -------------------------------------------
# Prefer the sqlite3 CLI (.backup is online-safe); fall back to Node's
# built-in node:sqlite backup API, which is what the Docker image has.
if [ -f "$DATA_DIR/mirexa.db" ]; then
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$DATA_DIR/mirexa.db" ".backup '$WORK/mirexa.db'"
  else
    DATA_DIR="$DATA_DIR" WORK="$WORK" node -e '
      const { DatabaseSync, backup } = require("node:sqlite");
      const path = require("node:path");
      (async () => {
        const db = new DatabaseSync(path.join(process.env.DATA_DIR, "mirexa.db"), { readOnly: true });
        await backup(db, path.join(process.env.WORK, "mirexa.db"));
        db.close();
      })().catch((err) => { console.error(err); process.exit(1); });
    '
  fi
else
  echo "warning: $DATA_DIR/mirexa.db not found, backing up blobs only" >&2
fi

# --- Blobs (already AES-256-GCM encrypted at rest) -------------------------
mkdir -p "$WORK/blobs"
if [ -d "$DATA_DIR/blobs" ]; then
  cp -a "$DATA_DIR/blobs/." "$WORK/blobs/" 2>/dev/null || true
fi

# --- Tarball ---------------------------------------------------------------
ARCHIVE="$BACKUP_DIR/mirexa-backup-$STAMP.tar.gz"
tar -czf "$ARCHIVE" -C "$WORK" .
echo "backup written: $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"

# --- Rotation: keep the newest $KEEP ---------------------------------------
# shellcheck disable=SC2012
ls -1t "$BACKUP_DIR"/mirexa-backup-*.tar.gz 2>/dev/null | tail -n "+$((KEEP + 1))" | while read -r old; do
  echo "rotating out: $old"
  rm -f "$old"
done

# --- Optional off-server copy ----------------------------------------------
# Set MIREXA_BACKUP_REMOTE to an rsync target with key-based SSH already
# configured, e.g.:
#   MIREXA_BACKUP_REMOTE=user@backup-host:/srv/mirexa-backups/
# Or use rclone instead, e.g.:
#   rclone copy "$BACKUP_DIR" remote:mirexa-backups --max-age 25h
if [ -n "${MIREXA_BACKUP_REMOTE:-}" ]; then
  rsync -az "$ARCHIVE" "$MIREXA_BACKUP_REMOTE"
  echo "copied to $MIREXA_BACKUP_REMOTE"
fi
