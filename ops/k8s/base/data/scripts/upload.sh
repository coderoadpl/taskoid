#!/bin/sh
set -eu

handoff="${BACKUP_HANDOFF_DIR:-/work}"
backup_dir="${BACKUP_DIR:-/backups}"
trap ': >"$handoff/upload-failed"' 0

while [ ! -f "$handoff/ready" ]; do
  [ ! -f "$handoff/backup-failed" ] || exit 1
  sleep 2
done

artifact="$(cat "$handoff/artifact")"
prefix="${S3_PREFIX:-}"
prefix="${prefix%/}"
remote="offsite:${S3_BUCKET}${prefix:+/${prefix}}/${artifact}"

for suffix in .counts .sha256 ''; do
  rclone copyto "${backup_dir}/${artifact}${suffix}" "${remote}${suffix}" \
    --immutable \
    --s3-no-check-bucket \
    --transfers 1
done

: >"$handoff/uploaded"
trap - 0
printf 'Uploaded encrypted backup %s\n' "$artifact"
