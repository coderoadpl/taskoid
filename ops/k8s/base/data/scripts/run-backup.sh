#!/bin/sh
set -eu

handoff="${BACKUP_HANDOFF_DIR:-/work}"
scripts="$(dirname -- "$0")"

if ! published="$(BACKUP_TABLE_COUNTS_SQL="$scripts/table-counts.sql" sh "$scripts/backup.sh" once)"; then
  : >"$handoff/backup-failed"
  exit 1
fi

artifact="$(basename -- "$published")"
printf '%s\n' "$artifact" >"$handoff/artifact"
: >"$handoff/ready"
printf 'Created local encrypted backup %s\n' "$artifact"

while [ ! -f "$handoff/uploaded" ]; do
  [ ! -f "$handoff/upload-failed" ] || exit 1
  sleep 2
done
printf 'Backup run completed for %s\n' "$artifact"
