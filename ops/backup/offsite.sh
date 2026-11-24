#!/bin/sh
set -eu

log() {
  printf '%s offsite: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

backup_dir="${BACKUP_DIR:-/backups}"
prefix="${BACKUP_PREFIX:-taskoid}"
interval_seconds="${BACKUP_INTERVAL_SECONDS:-3600}"
bucket="${S3_BUCKET:-}"
remote_prefix="${S3_PREFIX:-}"
remote_prefix="${remote_prefix%/}"

if [ -z "$bucket" ]; then
  log 'BACKUP_S3_BUCKET is not set; the offsite copy is optional, so enable this profile only after configuring it'
  exit 1
fi
case "$prefix" in
  '' | *[!A-Za-z0-9_-]*) log "BACKUP_PREFIX may contain only letters, digits, '_' and '-'"; exit 1 ;;
esac
case "$interval_seconds" in
  '' | *[!0-9]*) log 'BACKUP_INTERVAL_SECONDS must be a whole number of seconds'; exit 1 ;;
esac

if [ -n "$remote_prefix" ]; then
  remote="offsite:${bucket}/${remote_prefix}"
else
  remote="offsite:${bucket}"
fi

trap 'log "stopping"; exit 0' INT TERM
while :; do
  if rclone copy "$backup_dir" "$remote" \
    --include "/${prefix}-*.dump.gpg" \
    --include "/${prefix}-*.dump.gpg.sha256" \
    --immutable \
    --s3-no-check-bucket \
    --transfers 1 \
    --log-level NOTICE; then
    log "copied the encrypted artifacts in ${backup_dir} to the offsite bucket"
  else
    log "the offsite copy failed; the next attempt is in ${interval_seconds}s"
  fi
  sleep "$interval_seconds" &
  wait "$!" || true
done
