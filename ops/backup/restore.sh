#!/bin/sh
set -eu
umask 077

fail() {
  printf 'restore: %s\n' "$*" >&2
  exit "${2:-1}"
}

refuse() {
  printf 'restore: %s\n' "$1" >&2
  exit 2
}

if [ $# -ne 1 ]; then
  printf 'Usage: PASSPHRASE_FILE=/path/to/key RESTORE_CONFIRM=<target database> %s DUMP_FILE.dump.gpg\n' "$0" >&2
  exit 2
fi

dump_file="$1"
mode="${RESTORE_MODE:-compose}"
pg_major="${RESTORE_PG_MAJOR:-16}"
case "$pg_major" in
  '' | 0* | *[!0-9]*) refuse 'RESTORE_PG_MAJOR must be a whole number, at least 1, without leading zeros' ;;
esac
[ -n "${PASSPHRASE_FILE:-}" ] || refuse 'PASSPHRASE_FILE is required'
[ -n "${RESTORE_CONFIRM:-}" ] || refuse 'RESTORE_CONFIRM is required and must equal the target database name'

case "$mode" in
  compose | direct) ;;
  *) refuse "RESTORE_MODE must be compose or direct, not '$mode'" ;;
esac

safe_database_name() {
  [ "${#1}" -le 63 ] || return 1
  case "$1" in
    postgres | template0 | template1) return 1 ;;
    [A-Za-z_]*) ;;
    *) return 1 ;;
  esac
  case "$1" in
    *[!A-Za-z0-9_-]*) return 1 ;;
  esac
  return 0
}

confirm_target() {
  safe_database_name "$1" || refuse "refusing unsafe target database name '$1'"
  [ "$RESTORE_CONFIRM" = "$1" ] || refuse "RESTORE_CONFIRM must equal the target database name '$1'"
}

compose() {
  orig_count=$#
  rem="$compose_files"
  while :; do
    case "$rem" in
      *"$compose_sep"*)
        entry="${rem%%"$compose_sep"*}"
        rem="${rem#*"$compose_sep"}"
        set -- "$@" -f "$entry"
        ;;
      *)
        set -- "$@" -f "$rem"
        break
        ;;
    esac
  done
  set -- "$@" --profile edge --profile backup --profile backup-offsite
  rotated=0
  while [ "$rotated" -lt "$orig_count" ]; do
    arg="$1"
    shift
    set -- "$@" "$arg"
    rotated=$((rotated + 1))
  done
  docker compose --project-directory "$compose_dir" "$@"
}

configured_compose_database() {
  configured="$(compose config --format json postgres | tr ',{}' '\n\n\n' | sed -n 's/^[[:space:]]*"POSTGRES_DB":[[:space:]]*"\([^"]*\)"[[:space:]]*$/\1/p')"
  [ "$(printf '%s\n' "$configured" | grep -c .)" -eq 1 ] || refuse 'cannot read POSTGRES_DB of the postgres service from docker compose config'
  printf '%s' "$configured"
}

if [ "$mode" = direct ]; then
  target_database="${RESTORE_DATABASE:-}"
  [ -n "$target_database" ] || refuse 'RESTORE_DATABASE is required in direct mode'
  confirm_target "$target_database"
  maintenance_database="${RESTORE_MAINTENANCE_DB:-postgres}"
  case "$maintenance_database" in
    '' | [!A-Za-z_]* | *[!A-Za-z0-9_-]*) refuse 'RESTORE_MAINTENANCE_DB must be a plain database name, never a connection string or URI' ;;
  esac
else
  command -v docker >/dev/null 2>&1 || refuse 'required command is missing: docker'
  script_dir="$(cd "$(dirname -- "$0")" && pwd)"
  compose_dir="$(cd "${COMPOSE_DIR:-${script_dir}/../..}" && pwd)"
  compose_sep="${COMPOSE_PATH_SEPARATOR:-:}"
  [ "${#compose_sep}" -eq 1 ] || refuse 'COMPOSE_PATH_SEPARATOR must be a single character'
  raw_compose_files="${COMPOSE_FILE:-docker-compose.prod.yml}"
  compose_files=''
  rem="$raw_compose_files"
  while :; do
    case "$rem" in
      *"$compose_sep"*)
        entry="${rem%%"$compose_sep"*}"
        rem="${rem#*"$compose_sep"}"
        has_more=1
        ;;
      *)
        entry="$rem"
        has_more=0
        ;;
    esac
    [ -n "$entry" ] || refuse 'COMPOSE_FILE must not contain an empty entry'
    case "$entry" in
      /*) resolved="$entry" ;;
      *) resolved="${compose_dir}/${entry}" ;;
    esac
    [ -f "$resolved" ] || refuse "the compose file does not exist: $resolved"
    if [ -z "$compose_files" ]; then
      compose_files="$resolved"
    else
      compose_files="${compose_files}${compose_sep}${resolved}"
    fi
    [ "$has_more" -eq 1 ] || break
  done
  target_database="$(configured_compose_database)"
  confirm_target "$target_database"
fi

if [ ! -r "$dump_file" ] || [ ! -r "$PASSPHRASE_FILE" ]; then
  refuse 'the dump and passphrase files must both be readable'
fi

if [ "$(head -c 5 -- "$dump_file")" = PGDMP ]; then
  refuse 'refusing a plain, unencrypted pg_dump file; restore only GPG-encrypted .dump.gpg artifacts'
fi

for command_name in gpg sha256sum; do
  command -v "$command_name" >/dev/null 2>&1 || refuse "required command is missing: $command_name"
done

checksum_file="${dump_file}.sha256"
[ -r "$checksum_file" ] || refuse "the checksum sidecar is required: $checksum_file"
expected_digest="$(awk 'NR == 1 { print $1 }' "$checksum_file")"
sidecar_name="$(awk 'NR == 1 { sub(/^\*/, "", $2); print $2 }' "$checksum_file")"
case "$expected_digest" in
  '' | *[!0-9a-f]*) refuse 'the checksum sidecar does not hold a SHA-256 digest' ;;
esac
[ "${#expected_digest}" -eq 64 ] || refuse 'the checksum sidecar does not hold a SHA-256 digest'
[ "$sidecar_name" = "$(basename -- "$dump_file")" ] || refuse "the checksum sidecar names '$sidecar_name', not this dump"
actual_digest="$(sha256sum <"$dump_file" | cut -d ' ' -f 1)"
[ "$actual_digest" = "$expected_digest" ] || refuse 'checksum mismatch: the dump does not match its sidecar'
printf 'restore: checksum verified\n'

restore_tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/taskoid-restore.XXXXXX")"
GNUPGHOME="${restore_tmp_dir}/gnupg"
export GNUPGHOME
mkdir -m 700 -- "$GNUPGHOME"
plain_dump="${restore_tmp_dir}/restore.dump"
gpg_status="${restore_tmp_dir}/gpg.status"
trap 'gpgconf --kill gpg-agent >/dev/null 2>&1 || true; rm -rf -- "$restore_tmp_dir"' EXIT
trap 'exit 1' HUP INT TERM

if ! gpg \
  --decrypt \
  --batch \
  --quiet \
  --no-symkey-cache \
  --pinentry-mode loopback \
  --passphrase-file "$PASSPHRASE_FILE" \
  --status-file "$gpg_status" \
  --output "$plain_dump" \
  "$dump_file"; then
  fail 'the dump does not decrypt with this passphrase'
fi
if ! grep -q '^\[GNUPG:\] DECRYPTION_OKAY' "$gpg_status"; then
  refuse 'refusing a file that is not an integrity-protected GPG-encrypted artifact'
fi
chmod 600 "$plain_dump"
printf 'restore: decrypted into private temporary space\n'

restore_direct() {
  for command_name in pg_restore psql dropdb createdb vacuumdb; do
    command -v "$command_name" >/dev/null 2>&1 || refuse "required command is missing: $command_name"
  done
  found_major="$(pg_restore --version | sed -n 's/^pg_restore (PostgreSQL) \([0-9][0-9]*\).*/\1/p')"
  [ "$found_major" = "$pg_major" ] || fail "restore requires PostgreSQL client major $pg_major; found '${found_major}'"
  server_version_num="$(psql --no-psqlrc --dbname "$maintenance_database" --tuples-only --no-align --command 'SHOW server_version_num;' | tr -d '\r[:space:]')" || fail 'cannot read target PostgreSQL server version'
  case "$server_version_num" in
    '' | *[!0-9]*) fail "cannot parse target PostgreSQL server version: '${server_version_num}'" ;;
  esac
  server_major=$((server_version_num / 10000))
  [ "$server_major" = "$pg_major" ] || fail "restore requires PostgreSQL server major $pg_major; found '${server_major}'"
  pg_restore --list "$plain_dump" >/dev/null || fail 'pg_restore cannot read the dump catalog'
  dropdb --maintenance-db "$maintenance_database" --force --if-exists "$target_database"
  createdb --maintenance-db "$maintenance_database" "$target_database"
  pg_restore --dbname "$target_database" --exit-on-error --no-owner --no-privileges "$plain_dump"
  vacuumdb --dbname "$target_database" --analyze-in-stages >/dev/null
  printf 'restore: restored into database %s\n' "$target_database"
}

restore_compose() {
  services="$(compose config --services)"
  postgres_was_running=0
  if [ -n "$(compose ps --status running --quiet postgres 2>/dev/null || true)" ]; then
    postgres_was_running=1
  fi
  compose up -d postgres >/dev/null
  ready=0
  attempt=0
  while [ "$attempt" -lt 60 ]; do
    if compose exec -T postgres sh -c 'pg_isready -h 127.0.0.1 -p 5432 -U "$POSTGRES_USER"' >/dev/null 2>&1; then
      ready=1
      break
    fi
    attempt=$((attempt + 1))
    sleep 2
  done
  if [ "$ready" -ne 1 ]; then
    if [ "$postgres_was_running" -eq 0 ]; then
      compose stop postgres >/dev/null 2>&1 || true
    fi
    fail "Postgres did not become ready. Check 'docker compose logs postgres': if the data volume was created by another PostgreSQL major, the existing volume was not changed; use docker-compose.pg17.yml (COMPOSE_FILE=docker-compose.prod.yml:docker-compose.pg17.yml and RESTORE_PG_MAJOR=17) so PostgreSQL 17 uses a separate volume"
  fi

  found_major="$(compose exec -T postgres pg_restore --version | tr -d '\r' | sed -n 's/^pg_restore (PostgreSQL) \([0-9][0-9]*\).*/\1/p')"
  [ "$found_major" = "$pg_major" ] || fail "restore requires PostgreSQL client major $pg_major; found '${found_major}'"
  server_version_num="$(compose exec -T postgres sh -eu -c 'psql --no-psqlrc --username "$POSTGRES_USER" --dbname postgres --tuples-only --no-align --command "SHOW server_version_num;"' | tr -d '\r[:space:]')" || fail 'cannot read target PostgreSQL server version'
  case "$server_version_num" in
    '' | *[!0-9]*) fail "cannot parse target PostgreSQL server version: '${server_version_num}'" ;;
  esac
  server_major=$((server_version_num / 10000))
  [ "$server_major" = "$pg_major" ] || fail "restore requires PostgreSQL server major $pg_major; found '${server_major}'"
  compose exec -T postgres pg_restore --list <"$plain_dump" >/dev/null || fail 'pg_restore cannot read the dump catalog'

  database="$(compose exec -T postgres sh -eu -c 'printf "%s" "$POSTGRES_DB"' | tr -d '\r')"
  database_user="$(compose exec -T postgres sh -eu -c 'printf "%s" "$POSTGRES_USER"' | tr -d '\r')"
  [ "$database" = "$target_database" ] || fail "the running postgres service uses database '$database', not the configured '$target_database'"

  for service in app caddy backup backup-offsite; do
    if printf '%s\n' "$services" | grep -qx "$service"; then
      compose stop "$service" >/dev/null
    fi
  done
  compose exec -T postgres dropdb \
    --username "$database_user" \
    --maintenance-db postgres \
    --force \
    --if-exists \
    "$database"
  compose exec -T postgres createdb \
    --username "$database_user" \
    --owner "$database_user" \
    "$database"
  compose exec -T postgres pg_restore \
    --username "$database_user" \
    --dbname "$database" \
    --exit-on-error \
    --no-owner \
    --no-privileges \
    <"$plain_dump"
  compose exec -T postgres vacuumdb \
    --username "$database_user" \
    --dbname "$database" \
    --analyze-in-stages >/dev/null
  printf 'restore: restored into database %s. The app, Caddy and the backup services remain stopped for verification.\n' "$database"
}

if [ "$mode" = direct ]; then
  restore_direct
else
  restore_compose
fi
