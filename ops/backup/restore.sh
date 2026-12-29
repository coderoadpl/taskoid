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
  docker compose \
    --project-directory "$compose_dir" \
    -f "$compose_file" \
    --profile edge \
    --profile backup \
    --profile backup-offsite \
    "$@"
}

image_major_from() {
  image_without_digest="${1%%@*}"
  image_name="${image_without_digest##*/}"
  case "$image_name" in
    *:*)
      image_tag="${image_name#*:}"
      printf '%s\n' "$image_tag" | sed -n 's/^\([0-9][0-9]*\)\([.-].*\)\{0,1\}$/\1/p'
      ;;
  esac
}

parse_compose_postgres_config() {
  awk '
    { buf = buf $0 "\n" }
    END {
      n = length(buf)
      i = 1
      depth = 0
      db_count = 0
      project = ""
      image = ""
      db = ""
      mount_type = ""
      mount_source = ""
      cur_type = ""
      cur_source = ""
      cur_target = ""
      expect_val = 0

      while (i <= n) {
        c = substr(buf, i, 1)
        if (c ~ /[ \t\r\n]/) { i++; continue }
        if (c == "{") {
          depth++
          kind[depth] = "O"
          key[depth] = ""
          expect_val = 0
          if (depth == 5 && key[1] == "services" && key[2] == "postgres" && key[3] == "volumes" && kind[4] == "A") {
            cur_type = ""; cur_source = ""; cur_target = ""
          }
          i++; continue
        }
        if (c == "}") {
          if (depth == 5 && key[1] == "services" && key[2] == "postgres" && key[3] == "volumes" && kind[4] == "A") {
            if (cur_target == "/var/lib/postgresql/data") {
              mount_type = cur_type
              mount_source = cur_source
            }
          }
          delete kind[depth]; delete key[depth]
          depth--
          expect_val = 0
          i++; continue
        }
        if (c == "[") {
          depth++
          kind[depth] = "A"
          key[depth] = ""
          expect_val = 0
          i++; continue
        }
        if (c == "]") {
          delete kind[depth]; delete key[depth]
          depth--
          expect_val = 0
          i++; continue
        }
        if (c == ":") { expect_val = 1; i++; continue }
        if (c == ",") { expect_val = 0; i++; continue }
        if (c == "\"") {
          i++
          val = ""
          while (i <= n) {
            ch = substr(buf, i, 1)
            if (ch == "\\") {
              i++
              if (i <= n) { val = val substr(buf, i, 1); i++ }
              continue
            }
            if (ch == "\"") { i++; break }
            val = val ch
            i++
          }
          if (kind[depth] == "O" && !expect_val) {
            key[depth] = val
          } else if (kind[depth] == "O" && expect_val) {
            if (depth == 1 && key[1] == "name") project = val
            else if (depth == 3 && key[1] == "services" && key[2] == "postgres" && key[3] == "image") image = val
            else if (depth == 4 && key[1] == "services" && key[2] == "postgres" && key[3] == "environment" && key[4] == "POSTGRES_DB") {
              db = val; db_count++
            } else if (depth == 5 && key[1] == "services" && key[2] == "postgres" && key[3] == "volumes" && kind[4] == "A") {
              if (key[5] == "type") cur_type = val
              else if (key[5] == "source") cur_source = val
              else if (key[5] == "target") cur_target = val
            } else if (depth == 3 && key[1] == "volumes" && key[3] == "name") {
              vol_name[key[2]] = val
            }
            expect_val = 0
          }
          continue
        }
        while (i <= n && substr(buf, i, 1) !~ /[] \t\r\n,}]/) i++
        expect_val = 0
      }

      if (project == "") project = "taskoid"
      data_volume = ""
      if (mount_type == "bind") {
        data_volume = mount_source
      } else if (mount_source != "" && (mount_source in vol_name)) {
        data_volume = vol_name[mount_source]
      } else if (mount_source == "" && ("pgdata" in vol_name)) {
        data_volume = vol_name["pgdata"]
      }

      printf "PROJECT\t%s\n", project
      printf "DB_COUNT\t%d\n", db_count
      printf "DB\t%s\n", db
      printf "IMAGE\t%s\n", image
      printf "MOUNT_TYPE\t%s\n", mount_type
      printf "DATA_VOLUME\t%s\n", data_volume
    }
  '
}

read_compose_postgres_config() {
  raw_config="$(compose config --format json postgres)" || refuse 'cannot read postgres service configuration from docker compose config'
  parsed_config="$(printf '%s\n' "$raw_config" | parse_compose_postgres_config)"
  compose_project="$(printf '%s\n' "$parsed_config" | awk -F '\t' '$1 == "PROJECT" { print $2 }')"
  compose_db_count="$(printf '%s\n' "$parsed_config" | awk -F '\t' '$1 == "DB_COUNT" { print $2 }')"
  compose_db="$(printf '%s\n' "$parsed_config" | awk -F '\t' '$1 == "DB" { print $2 }')"
  compose_image="$(printf '%s\n' "$parsed_config" | awk -F '\t' '$1 == "IMAGE" { print $2 }')"
  compose_mount_type="$(printf '%s\n' "$parsed_config" | awk -F '\t' '$1 == "MOUNT_TYPE" { print $2 }')"
  compose_data_volume="$(printf '%s\n' "$parsed_config" | awk -F '\t' '$1 == "DATA_VOLUME" { print $2 }')"
  [ "$compose_db_count" = 1 ] && [ -n "$compose_db" ] || refuse 'cannot read POSTGRES_DB of the postgres service from docker compose config'
}

check_compose_postgres_target() {
  configured_image_major="$(image_major_from "$compose_image")"
  if [ -n "$configured_image_major" ] && [ "$configured_image_major" != "$pg_major" ]; then
    refuse "configured postgres image '$compose_image' is PostgreSQL $configured_image_major, not RESTORE_PG_MAJOR=$pg_major"
  fi
  if [ "$pg_major" != 16 ] && [ "$compose_mount_type" != bind ]; then
    [ -n "$compose_data_volume" ] || refuse "cannot read the postgres data volume name from docker compose config; refusing to start PostgreSQL $pg_major without confirming it is not on the PostgreSQL 16 volume"
    if [ "$compose_data_volume" = taskoid_pgdata ] || [ "$compose_data_volume" = "${compose_project}_pgdata" ]; then
      refuse "refusing to start PostgreSQL $pg_major on the default PostgreSQL 16 volume '$compose_data_volume'; set POSTGRES_DATA_VOLUME to a new volume (for example ${compose_project}_pgdata_${pg_major})"
    fi
  fi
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
  compose_file="${COMPOSE_FILE:-docker-compose.prod.yml}"
  case "$compose_file" in
    /*) ;;
    *) compose_file="${compose_dir}/${compose_file}" ;;
  esac
  [ -f "$compose_file" ] || refuse "the compose file does not exist: $compose_file"
  read_compose_postgres_config
  target_database="$compose_db"
  confirm_target "$target_database"
  check_compose_postgres_target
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
  [ "$ready" -eq 1 ] || fail 'Postgres did not become ready'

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
