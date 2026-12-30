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
max_kib="${BACKUP_MAX_KIB:-}"
stamp_pattern="${prefix}-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z"
random_pattern='[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]'
counts_sql="${BACKUP_TABLE_COUNTS_SQL:-}"
counts_timeout_seconds="${BACKUP_COUNTS_TIMEOUT_SECONDS:-60}"

cleanup_run() {
  trap '' HUP INT TERM
  trap - EXIT
  exec 3>&-
  if [ -n "$snapshot_pid" ]; then
    kill "$snapshot_pid" 2>/dev/null || true
    wait "$snapshot_pid" 2>/dev/null || true
  fi
  gpgconf --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf -- "$work"
  rm -f -- "$partial" "$sidecar_partial" "$counts_partial"
  [ -z "$unpaired_sidecar" ] || rm -f -- "$unpaired_sidecar"
  [ -z "$unpaired_counts" ] || rm -f -- "$unpaired_counts"
}

case "$prefix" in
  '' | *[!A-Za-z0-9_-]*) die "BACKUP_PREFIX may contain only letters, digits, '_' and '-'" ;;
esac
is_count "$retention_days" || die 'BACKUP_RETENTION_DAYS must be a whole number of days, at least 1, without leading zeros'
is_count "$interval_seconds" || die 'BACKUP_INTERVAL_SECONDS must be a whole number of seconds, at least 1, without leading zeros'
is_count "$counts_timeout_seconds" || die 'BACKUP_COUNTS_TIMEOUT_SECONDS must be a whole number of seconds, at least 1, without leading zeros'
is_count "$pg_major" || die 'BACKUP_PG_MAJOR must be a whole number, at least 1, without leading zeros'

[ -z "$max_kib" ] || is_count "$max_kib" || die 'BACKUP_MAX_KIB must be a positive whole number without leading zeros'

# Keep the newest previous, checksum-verified pair while making room. Never
# erase the last recovery point to fit a larger replacement.
make_room() {
  counts_bytes=0
  [ -z "$counts_sql" ] || counts_bytes="$(wc -c <"$counts_staged")"
  required_kib=$((($(wc -c <"$staged") + counts_bytes + 1023) / 1024 + 1024))
  available_kib() {
    space="$(df -Pk "$backup_dir")" || die 'cannot read free space on the backup volume'
    available="$(printf '%s\n' "$space" | awk 'NR == 2 { print $4 }')"
    case "$available" in '' | *[!0-9]*) die 'cannot determine free space on the backup volume' ;; esac
    if [ -n "$max_kib" ]; then
      used_line="$(du -sk "$backup_dir")" || die 'cannot measure the backup directory'
      used="$(printf '%s\n' "$used_line" | awk '{ print $1 }')"
      case "$used" in '' | *[!0-9]*) die 'cannot measure the backup directory' ;; esac
      budget_available=$((max_kib - used))
      [ "$available" -le "$budget_available" ] || available="$budget_available"
    fi
  }
  available_kib
  [ "$available" -lt "$required_kib" ] || return 0
  find "$backup_dir" -maxdepth 1 -type f \( -name "${stamp_pattern}.dump.gpg" -o -name "${stamp_pattern}-${random_pattern}.dump.gpg" \) >"${work}/candidates.raw" || die 'cannot list previous backups; refusing capacity pruning'
  LC_ALL=C sort "${work}/candidates.raw" >"${work}/candidates"
  newest="$(tail -n 1 "${work}/candidates")"
  [ -n "$newest" ] && [ -f "${newest}.sha256" ] || die 'backup volume is full and has no previous checksum pair; enlarge it'
  previous_hash="$(sha256sum <"$newest")" || die 'cannot hash newest previous backup; refusing capacity pruning'
  previous_hash="${previous_hash%% *}"
  [ "$(cat "${newest}.sha256")" = "${previous_hash}  $(basename -- "$newest")" ] || die 'newest previous backup checksum does not verify; refusing capacity pruning'
  # Plan before deleting: insufficient reclaimable space must not erase history.
  reclaimable=0
  while IFS= read -r old; do
    [ "$old" != "$newest" ] || continue
    if [ -f "${old}.counts" ]; then
      sizes="$(du -k "$old" "${old}.sha256" "${old}.counts")" || die 'cannot measure previous pairs; refusing capacity pruning'
    else
      sizes="$(du -k "$old" "${old}.sha256")" || die 'cannot measure previous pairs; refusing capacity pruning'
    fi
    pair_kib="$(printf '%s\n' "$sizes" | awk '{ total += $1 } END { print total }')"
    reclaimable=$((reclaimable + pair_kib))
  done <"${work}/candidates"
  [ $((available + reclaimable)) -ge "$required_kib" ] || die 'backup volume cannot fit a new dump while retaining the newest previous pair; nothing pruned, enlarge it'
  while IFS= read -r old; do
    [ "$old" != "$newest" ] || continue
    if [ -f "${old}.counts" ]; then
      log "capacity retention: removing $(basename -- "$old") and its checksum and counts; newest previous pair is kept"
    else
      log "capacity retention: removing $(basename -- "$old") and its checksum; newest previous pair is kept"
    fi
    rm -f -- "$old" "${old}.sha256" "${old}.counts"
    available_kib
    [ "$available" -lt "$required_kib" ] || return 0
  done <"${work}/candidates"
  die 'backup volume cannot fit a new dump while retaining the newest previous pair; enlarge it'
}

run_once() {
  if [ ! -r "$passphrase_file" ] || [ ! -s "$passphrase_file" ]; then
    die "the passphrase file is missing, unreadable or empty: $passphrase_file"
  fi
  for command_name in pg_dump pg_restore gpg sha256sum; do
    command -v "$command_name" >/dev/null 2>&1 || die "required command is missing: $command_name"
  done
  found_major="$(pg_dump --version | sed -n 's/^pg_dump (PostgreSQL) \([0-9][0-9]*\).*/\1/p')"
  [ "$found_major" = "$pg_major" ] || die "pg_dump major $pg_major is required; found '${found_major}'"
  found_restore_major="$(pg_restore --version | sed -n 's/^pg_restore (PostgreSQL) \([0-9][0-9]*\).*/\1/p')"
  [ "$found_restore_major" = "$pg_major" ] || die "pg_restore major $pg_major is required; found '${found_restore_major}'"

  mkdir -p -- "$backup_dir"
  work="$(mktemp -d "${work_root}/taskoid-backup.XXXXXX")"
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  # The mktemp suffix keeps two runs started in the same second from sharing artifact, partial and sidecar paths.
  artifact="${prefix}-${timestamp}-${work##*.}.dump.gpg"
  final="${backup_dir}/${artifact}"
  partial="${backup_dir}/.${artifact}.partial"
  staged="${work}/${artifact}.partial"
  sidecar_partial="${backup_dir}/.${artifact}.sha256.partial"
  counts_partial="${backup_dir}/.${artifact}.counts.partial"
  counts_staged="${work}/${artifact}.counts.partial"
  snapshot_pid=''
  unpaired_counts=''
  GNUPGHOME="${work}/gnupg"
  export GNUPGHOME
  mkdir -m 700 -- "$GNUPGHOME"
  unpaired_sidecar=''
  trap cleanup_run EXIT
  trap 'cleanup_run; exit 1' HUP INT TERM

  if [ -e "$final" ] || [ -e "${final}.sha256" ] || [ -e "${final}.counts" ]; then
    die "refusing to overwrite an existing artifact or sidecar: $artifact"
  fi

  set --
  if [ -n "$counts_sql" ]; then
    command -v psql >/dev/null 2>&1 || die 'required command is missing: psql'
    [ -r "$counts_sql" ] || die 'the table-counts SQL file is unreadable'
    mkfifo "${work}/snapshot-input"
    psql --no-psqlrc --quiet --tuples-only --no-align --field-separator ' ' --set ON_ERROR_STOP=1 \
      --set snapshot_file="${work}/snapshot" --set counts_file="$counts_staged" \
      --set counts_sql="$counts_sql" --set ready_file="${work}/snapshot-ready" <"${work}/snapshot-input" &
    snapshot_pid="$!"
    exec 3>"${work}/snapshot-input"
    if ! (trap '' PIPE; printf '%s\n' \
      'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' \
      "SET LOCAL statement_timeout = '${counts_timeout_seconds}s';" \
      '\o :snapshot_file' 'SELECT pg_export_snapshot();' \
      '\o :counts_file' '\i :counts_sql' \
      '\o :ready_file' '\qecho ready' '\o' >&3) 2>/dev/null; then
      die 'the source snapshot session ended before initialization; nothing was published'
    fi
    waited=0
    while [ ! -s "${work}/snapshot-ready" ]; do
      kill -0 "$snapshot_pid" 2>/dev/null || die 'the source snapshot or row counts failed; nothing was published'
      [ "$waited" -lt "$counts_timeout_seconds" ] || die 'timed out taking the source snapshot and row counts; nothing was published'
      waited=$((waited + 1))
      sleep 1
    done
    [ -s "$counts_staged" ] || die 'the source row counts are empty; nothing was published'
    snapshot="$(cat "${work}/snapshot")"
    [ -n "$snapshot" ] || die 'the source snapshot is empty; nothing was published'
    set -- --snapshot "$snapshot" --lock-wait-timeout=10s
  fi

  dump_failed="${work}/pg_dump.failed"
  {
    if ! pg_dump --format=custom --no-owner --no-privileges "$@"; then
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
    --output "$staged"
  [ ! -e "$dump_failed" ] || die 'pg_dump failed; nothing was published'
  if [ -n "$snapshot_pid" ]; then
    if ! (trap '' PIPE; printf '%s\n' 'COMMIT;' >&3) 2>/dev/null; then
      die 'the source snapshot session ended; nothing was published'
    fi
    exec 3>&-
    wait "$snapshot_pid" || die 'the source snapshot transaction failed; nothing was published'
    snapshot_pid=''
  fi

  plain="${work}/verify.dump"
  if ! gpg \
    --batch \
    --quiet \
    --no-symkey-cache \
    --pinentry-mode loopback \
    --passphrase-file "$passphrase_file" \
    --decrypt \
    --output "$plain" \
    "$staged"; then
    die "verification failed: the encrypted artifact does not decrypt; nothing was published"
  fi
  if ! pg_restore --list "$plain" >/dev/null; then
    die "verification failed: pg_restore cannot read the dump catalog; nothing was published"
  fi
  rm -f -- "$plain"

  # The verified encrypted dump is staged outside the backup volume, so a
  # full PVC cannot prevent us from reaching capacity retention.
  find "$backup_dir" -maxdepth 1 -type f \( -name ".${stamp_pattern}-${random_pattern}.dump.gpg.partial" -o -name ".${stamp_pattern}-${random_pattern}.dump.gpg.sha256.partial" -o -name ".${stamp_pattern}-${random_pattern}.dump.gpg.counts.partial" \) -mmin +1440 -exec rm -f -- {} +
  make_room
  digest="$(sha256sum <"$staged")" || die 'cannot hash the verified staged dump; nothing was published'
  digest="${digest%% *}"
  cp -- "$staged" "$partial"
  copied_digest="$(sha256sum <"$partial")" || die 'cannot hash the publication copy; nothing was published'
  copied_digest="${copied_digest%% *}"
  [ "$copied_digest" = "$digest" ] || die 'publication copy differs from the verified dump; nothing was published'
  rm -f -- "$staged"
  if [ -n "$counts_sql" ]; then
    counts_digest="$(sha256sum <"$counts_staged")" || die 'cannot hash the source row counts; nothing was published'
    counts_digest="${counts_digest%% *}"
    cp -- "$counts_staged" "$counts_partial"
    copied_counts_digest="$(sha256sum <"$counts_partial")" || die 'cannot hash the publication counts copy; nothing was published'
    copied_counts_digest="${copied_counts_digest%% *}"
    [ "$copied_counts_digest" = "$counts_digest" ] || die 'publication counts copy differs from the source row counts; nothing was published'
    rm -f -- "$counts_staged"
  fi
  printf '%s  %s\n' "$digest" "$artifact" >"$sidecar_partial"
  stop_requested=''
  trap 'stop_requested=1' HUP INT TERM
  unpaired_sidecar="${final}.sha256"
  if [ -n "$counts_sql" ]; then unpaired_counts="${final}.counts"; fi
  # A stop signal sent to the whole process group must not kill a rename that already committed.
  if ! (
    trap '' HUP INT TERM
    if [ -n "$counts_sql" ]; then mv -- "$counts_partial" "${final}.counts" || exit 1; fi
    mv -- "$sidecar_partial" "${final}.sha256" && mv -- "$partial" "$final"
  ); then
    [ -e "$final" ] || die 'publishing the artifact failed; nothing was published'
  fi
  unpaired_sidecar=''
  unpaired_counts=''
  trap 'cleanup_run; exit 1' HUP INT TERM
  [ -z "$stop_requested" ] || die "stopped after publishing ${artifact}; retention was skipped"

  find "$backup_dir" -maxdepth 1 -type f \
    \( -name "${stamp_pattern}.dump.gpg" -o -name "${stamp_pattern}.dump.gpg.sha256" -o -name "${stamp_pattern}.dump.gpg.counts" -o -name "${stamp_pattern}-${random_pattern}.dump.gpg" -o -name "${stamp_pattern}-${random_pattern}.dump.gpg.sha256" -o -name "${stamp_pattern}-${random_pattern}.dump.gpg.counts" \) \
    -mmin "+$((retention_days * 1440))" \
    -exec rm -f -- {} +
  find "$backup_dir" -maxdepth 1 -type f \( -name ".${stamp_pattern}-${random_pattern}.dump.gpg.partial" -o -name ".${stamp_pattern}-${random_pattern}.dump.gpg.sha256.partial" -o -name ".${stamp_pattern}-${random_pattern}.dump.gpg.counts.partial" \) -mmin +1440 -exec rm -f -- {} +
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
