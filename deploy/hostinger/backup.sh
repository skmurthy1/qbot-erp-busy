#!/usr/bin/env bash
# Nightly CloudBills backup on the cloudbills.in VPS.
#
# The database is snapshotted with VACUUM INTO rather than copied: the app keeps
# writing while cron runs, and a raw cp can capture a half-committed page.
set -euo pipefail

CONTAINER="${CONTAINER:-cloudbills-app-1}"
DATA_DIR="${DATA_DIR:-/srv/cloudbills/data}"
BACKUP_DIR="${BACKUP_DIR:-/srv/cloudbills/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "$BACKUP_DIR"

docker exec "$CONTAINER" node -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/app/data/nexora-books.db');
db.exec(\"VACUUM INTO '/tmp/nexora-backup.db'\");
db.close();
"
docker cp "$CONTAINER:/tmp/nexora-backup.db" "$BACKUP_DIR/nexora-books-$STAMP.db"
docker exec "$CONTAINER" rm -f /tmp/nexora-backup.db
gzip -f "$BACKUP_DIR/nexora-books-$STAMP.db"

tar -czf "$BACKUP_DIR/intake-$STAMP.tgz" -C "$DATA_DIR" intake
find "$BACKUP_DIR" -name 'nexora-books-*.db.gz' -mtime +"$KEEP_DAYS" -delete
find "$BACKUP_DIR" -name 'intake-*.tgz' -mtime +"$KEEP_DAYS" -delete

echo "backup $STAMP ok: $(du -sh "$BACKUP_DIR" | cut -f1) in $BACKUP_DIR"
