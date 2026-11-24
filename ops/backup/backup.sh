#!/bin/sh
set -eu
umask 077

log() {
  printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

die() {
  log "$*"
  exit 1
}

usage() {
  printf 'Usage: %s [once|loop]\n' "$0" >&2
  exit 2
}

is_count() {
  case "$1" in
    '' | 0* | *[!0-9]*) return 1 ;;
  esac
}

mode="${1:-once}"
[ $# -le 1 ] || usage
case "$mode" in
  once | loop) ;;
  *) usage ;;
esac

passphrase_file="${BACKUP_PASSPHRASE_FILE:-/run/secrets/backup_passphrase}"
backup_dir="${BACKUP_DIR:-/backups}"
prefix="${BACKUP_PREFIX:-taskoid}"
retention_days="${BACKUP_RETENTION_DAYS:-14}"
interval_seconds="${BACKUP_INTERVAL_SECONDS:-3600}"
work_root="${BACKUP_TMPDIR:-${TMPDIR:-/tmp}}"
pg_major="${BACKUP_PG_MAJOR:-16}"

case "$prefix" in
  '' | *[!A-Za-z0-9_-]*) die "BACKUP_PREFIX may contain only letters, digits, '_' and '-'" ;;
esac
is_count "$retention_days" || die 'BACKUP_RETENTION_DAYS must be a whole number of days, at least 1, without leading zeros'
is_count "$interval_seconds" || die 'BACKUP_INTERVAL_SECONDS must be a whole number of seconds, at least 1, without leading zeros'

run_once() {
  if [ ! -r "$passphrase_file" ] || [ ! -s "$passphrase_file" ]; then
    die "the passphrase file is missing, unreadable or empty: $passphrase_file"
  fi
  for command_name in pg_dump pg_restore gpg sha256sum; do
    command -v "$command_name" >/dev/null 2>&1 || die "required command is missing: $command_name"
  done
  found_major="$(pg_dump --version | sed -n 's/^pg_dump (PostgreSQL) \([0-9][0-9]*\).*/\1/p')"
  [ "$found_major" = "$pg_major" ] || die "pg_dump major $pg_major is required; found '${found_major}'"

  mkdir -p -- "$backup_dir"
  work="$(mktemp -d "${work_root}/taskoid-backup.XXXXXX")"
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  # The mktemp suffix keeps two runs started in the same second from sharing artifact, partial and sidecar paths.
  artifact="${prefix}-${timestamp}-${work##*.}.dump.gpg"
  final="${backup_dir}/${artifact}"
  partial="${backup_dir}/.${artifact}.partial"
  sidecar_partial="${backup_dir}/.${artifact}.sha256.partial"
  GNUPGHOME="${work}/gnupg"
  export GNUPGHOME
  mkdir -m 700 -- "$GNUPGHOME"
  unpaired_sidecar=''
  trap 'gpgconf --kill gpg-agent >/dev/null 2>&1 || true; rm -rf -- "$work"; rm -f -- "$partial" "$sidecar_partial"; [ -z "$unpaired_sidecar" ] || rm -f -- "$unpaired_sidecar"' EXIT
  trap 'exit 1' HUP INT TERM

  if [ -e "$final" ] || [ -e "${final}.sha256" ]; then
    die "refusing to overwrite an existing artifact or checksum: $artifact"
  fi

  dump_failed="${work}/pg_dump.failed"
  {
    if ! pg_dump --format=custom --no-owner --no-privileges; then
      : >"$dump_failed"
    fi
  } | gpg \
    --batch \
    --yes \
    --quiet \
    --no-symkey-cache \
    --pinentry-mode loopback \
    --passphrase-file "$passphrase_file" \
    --symmetric \
    --cipher-algo AES256 \
    --compress-algo none \
    --output "$partial"
  [ ! -e "$dump_failed" ] || die 'pg_dump failed; nothing was published'

  plain="${work}/verify.dump"
  if ! gpg \
    --batch \
    --quiet \
    --no-symkey-cache \
    --pinentry-mode loopback \
    --passphrase-file "$passphrase_file" \
    --decrypt \
    --output "$plain" \
    "$partial"; then
    die "verification failed: the encrypted artifact does not decrypt; nothing was published"
  fi
  if ! pg_restore --list "$plain" >/dev/null; then
    die "verification failed: pg_restore cannot read the dump catalog; nothing was published"
  fi
  rm -f -- "$plain"

  digest="$(sha256sum <"$partial" | cut -d ' ' -f 1)"
  printf '%s  %s\n' "$digest" "$artifact" >"$sidecar_partial"
  stop_requested=''
  trap 'stop_requested=1' HUP INT TERM
  unpaired_sidecar="${final}.sha256"
  # A stop signal sent to the whole process group must not kill a rename that already committed.
  if ! (
    trap '' HUP INT TERM
    mv -- "$sidecar_partial" "${final}.sha256" && mv -- "$partial" "$final"
  ); then
    [ -e "$final" ] || die 'publishing the artifact failed; nothing was published'
  fi
  unpaired_sidecar=''
  trap 'exit 1' HUP INT TERM
  [ -z "$stop_requested" ] || die "stopped after publishing ${artifact}; retention was skipped"

  find "$backup_dir" -maxdepth 1 -type f \
    \( -name "${prefix}-*.dump.gpg" -o -name "${prefix}-*.dump.gpg.sha256" \) \
    -mmin "+$((retention_days * 1440))" \
    -exec rm -f -- {} +
  find "$backup_dir" -maxdepth 1 -type f -name ".${prefix}-*.partial" -mmin +1440 -exec rm -f -- {} +
  date -u +%Y-%m-%dT%H:%M:%SZ >"${backup_dir}/.last-success"

  log "published ${artifact} (sha256 ${digest})"
  printf '%s\n' "$final"
}

if [ "$mode" = once ]; then
  run_once
  exit 0
fi

child=''
trap 'log "stopping"; [ -z "$child" ] || kill "$child" 2>/dev/null || true; exit 0' INT TERM
log "loop started: one run now, then one every ${interval_seconds}s measured from each run's start"
while :; do
  started="$(date +%s)"
  sh "$0" once >/dev/null &
  child="$!"
  if ! wait "$child"; then
    log "backup run failed; the next attempt starts ${interval_seconds}s after this one started"
  fi
  child=''
  pause=$((interval_seconds - ($(date +%s) - started)))
  [ "$pause" -ge 1 ] || pause=1
  sleep "$pause" &
  wait "$!" || true
done
