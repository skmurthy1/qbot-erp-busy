#!/usr/bin/env bash
# ============================================================================
# Online SQLite backup — safe to run while the app is serving.
#
# `cp nexora.db` under load copies a half-written database. VACUUM INTO uses
# SQLite's own snapshot mechanism and does not. The copy is then integrity
# checked before anything is rotated, so a corrupt backup never quietly
# replaces a good one.
# ============================================================================
set -euo pipefail

APP_ROOT="${APP_ROOT:-/home/ubuntu/nexora}"
DEST="${DEST:-$APP_ROOT/backups}"
KEEP_DAYS="${KEEP_DAYS:-7}"
S3_BUCKET="${S3_BUCKET:-}"
DB="$APP_ROOT/data/nexora.db"

mkdir -p "$DEST"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
TMP="$DEST/nexora-$STAMP.db"

if [ ! -f "$DB" ]; then
  echo "no database at $DB — nothing to back up" >&2
  exit 1
fi

sqlite3 "$DB" "VACUUM INTO '$TMP'"

CHECK="$(sqlite3 "$TMP" 'PRAGMA integrity_check;' | tail -1)"
if [ "$CHECK" != "ok" ]; then
  echo "BACKUP FAILED integrity_check: $CHECK" >&2
  mv "$TMP" "$DEST/FAILED-$STAMP.db"
  exit 1
fi

gzip -9 "$TMP"
SIZE="$(du -h "$TMP.gz" | cut -f1)"

if [ -n "$S3_BUCKET" ]; then
  aws s3 cp "$TMP.gz" "s3://$S3_BUCKET/nexora/$STAMP.db.gz" --only-show-errors \
    || echo "WARNING: local backup fine, S3 upload failed" >&2
fi

find "$DEST" -maxdepth 1 -name 'nexora-*.db.gz' -mtime +"$KEEP_DAYS" -delete

# Keep a pointer to the newest good copy so restore.sh can be run blind.
ls -1t "$DEST"/nexora-*.db.gz | head -1 > "$DEST/latest.txt"
echo "$(date -u +%FT%TZ) backup ok  $STAMP  $SIZE  integrity=$CHECK"
