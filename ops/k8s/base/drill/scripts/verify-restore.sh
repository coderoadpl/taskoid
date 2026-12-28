#!/bin/sh
set -eu

scripts="$(dirname -- "$0")"
restore_dir="${DRILL_RESTORE_DIR:-/restore}"
database="${RESTORE_DATABASE:?RESTORE_DATABASE is required}"
core_tables="${DRILL_CORE_TABLES:?DRILL_CORE_TABLES is required}"
present_tables="${DRILL_PRESENT_TABLES:?DRILL_PRESENT_TABLES is required}"
max_dump_age_seconds="${DRILL_MAX_DUMP_AGE_SECONDS:-7200}"
audit_window_seconds="${DRILL_AUDIT_WINDOW_SECONDS:-3600}"

fail() {
  printf 'drill: %s\n' "$*" >&2
  exit 1
}

rows_of() {
  printf '%s\n' "$counts" | awk -v name="public.$1" '$1 == name { print $2 }'
}

artifact="$(cat "${restore_dir}/artifact")"
dump_stamp="$(printf '%s\n' "$artifact" | sed -n 's/^.*-\([0-9]\{8\}T[0-9]\{6\}\)Z-[^-]*\.dump\.gpg$/\1/p')"
[ -n "$dump_stamp" ] || fail "cannot read the dump time from the artifact name '${artifact}'"

sh "${scripts}/restore.sh" "${restore_dir}/${artifact}"

counts="$(psql --dbname "$database" --no-psqlrc --quiet --tuples-only --no-align --field-separator ' ' \
  --set ON_ERROR_STOP=1 --file "${scripts}/table-counts.sql")"
printf '%s\n' "$counts"
for table in $core_tables $present_tables; do
  rows="$(rows_of "$table")"
  [ -n "$rows" ] || fail "the table ${table} is missing from the restored database"
done
for table in $core_tables; do
  rows="$(rows_of "$table")"
  [ "$rows" -gt 0 ] || fail "the core table ${table} is empty in the restored database"
done

verdict="$(psql --dbname "$database" --no-psqlrc --quiet --tuples-only --no-align --field-separator ' ' \
  --set ON_ERROR_STOP=1 \
  --set dump_stamp="$dump_stamp" \
  --set max_dump_age_seconds="$max_dump_age_seconds" \
  --set audit_window_seconds="$audit_window_seconds" \
  --file "${scripts}/freshness.sql")"
case "$verdict" in
  'dump-fresh audit-fresh') ;;
  'dump-fresh audit-stale')
    printf 'drill: audit history is quiet; audit age alone cannot prove data loss or the RPO\n'
    ;;
  dump-stale*) fail "the newest off-site dump (${artifact}) is older than ${max_dump_age_seconds}s" ;;
  *) fail "unexpected freshness verdict: ${verdict}" ;;
esac
printf 'drill: %s restored into %s and passed the row and freshness checks\n' "$artifact" "$database"
