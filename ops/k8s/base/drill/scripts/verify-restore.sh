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

expectation="${restore_dir}/${artifact}.counts"
if [ -e "$expectation" ]; then
  if ! printf '%s\n' "$counts" | awk '
    NF != 2 || $1 !~ /^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/ || $2 !~ /^(0|[1-9][0-9]*)$/ { invalid = 1; next }
    FILENAME == ARGV[1] {
      if ($1 in expected) invalid = 1
      expected[$1] = $2
      expected_rows++
      next
    }
    {
      if ($1 in actual) invalid = 1
      actual[$1] = $2
      actual_rows++
      if (!($1 in expected) || $2 != expected[$1]) invalid = 1
    }
    END {
      for (table in expected) if (!(table in actual)) invalid = 1
      exit (invalid || !expected_rows || !actual_rows)
    }
  ' "$expectation" -; then
    fail 'restored table row counts differ from the source expectation, or the row-count metadata is invalid'
  fi
  printf 'drill: restored table row counts match the source snapshot\n'
else
  printf 'drill: no source row-count expectation for this legacy backup; keeping the table and freshness checks\n'
fi

owner="$(psql --dbname "$database" --no-psqlrc --quiet --tuples-only --no-align \
  --set ON_ERROR_STOP=1 --file "${scripts}/owner.sql")"
[ "$owner" = 'owner-usable' ] || fail 'a restored workspace has no usable owner'
printf 'drill: every restored workspace has a usable owner\n'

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
