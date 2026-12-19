#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: PASSPHRASE_FILE=<file> RESTORE_CONFIRM=<database> restore.sh --context <kube context> --dump <file.dump.gpg>
                  [--database <database>] [--namespace <namespace>] [--local-port <port>]

Timed restore of one encrypted dump into the cluster database through a local
port-forward. The default target is the scratch database taskoid_rehearsal; a
restore into the live database (taskoid) needs the web and tailnet workloads
scaled to zero first. The sidecar <file>.sha256 must sit next to the dump.
USAGE
  exit 2
}

die() {
  printf 'restore: %s\n' "$*" >&2
  exit 1
}

context=''
dump=''
database='taskoid_rehearsal'
namespace='taskoid'
local_port='46355'
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --dump) [ $# -ge 2 ] || usage; dump="$2"; shift 2 ;;
    --database) [ $# -ge 2 ] || usage; database="$2"; shift 2 ;;
    --namespace) [ $# -ge 2 ] || usage; namespace="$2"; shift 2 ;;
    --local-port) [ $# -ge 2 ] || usage; local_port="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$context" ] && [ -n "$dump" ] || usage
[ -n "${PASSPHRASE_FILE:-}" ] || die 'PASSPHRASE_FILE is required'
[ "${RESTORE_CONFIRM:-}" = "$database" ] || die "RESTORE_CONFIRM must equal the target database name '${database}'"
case "$local_port" in
  '' | *[!0-9]*) die '--local-port must be a number' ;;
esac
for tool in kubectl psql pg_restore pg_isready; do
  command -v "$tool" >/dev/null 2>&1 || die "required command is missing: ${tool}"
done

k() {
  kubectl --context "$context" --namespace "$namespace" "$@"
}

if [ "$database" = taskoid ]; then
  for workload in taskoid-web taskoid-tailnet; do
    replicas="$(k get deployment "$workload" --ignore-not-found --output 'jsonpath={.spec.replicas}')"
    [ -z "$replicas" ] || [ "$replicas" = 0 ] || die "scale ${workload} to zero before restoring into the live database"
  done
fi

script_dir="$(cd "$(dirname -- "$0")" && pwd)"
backup_dir="$(cd "${script_dir}/../../backup" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/taskoid-k8s-restore.XXXXXX")"
forward_pid=''
cleanup() {
  [ -z "$forward_pid" ] || kill "$forward_pid" 2>/dev/null || true
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

k get secret taskoid-postgres --output 'jsonpath={.data.POSTGRES_PASSWORD}' | base64 -d >"${work}/password"
[ -s "${work}/password" ] || die "cannot read POSTGRES_PASSWORD from ${namespace}/taskoid-postgres"
printf '127.0.0.1:%s:*:taskoid_admin:%s\n' "$local_port" "$(sed -e 's/\\/\\\\/g' -e 's/:/\\:/g' "${work}/password")" >"${work}/pgpass"
rm -f -- "${work}/password"

k port-forward pod/taskoid-postgres-0 "${local_port}:5432" >/dev/null 2>&1 &
forward_pid=$!
attempt=0
until pg_isready --host 127.0.0.1 --port "$local_port" --quiet; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 30 ] || die 'the port-forward to taskoid-postgres-0 did not become ready'
  sleep 1
done

export PGPASSFILE="${work}/pgpass" PGHOST=127.0.0.1 PGPORT="$local_port" PGUSER=taskoid_admin
started="$(date +%s)"
RESTORE_MODE=direct RESTORE_DATABASE="$database" RESTORE_MAINTENANCE_DB=postgres sh "${backup_dir}/restore.sh" "$dump"
psql --dbname "$database" --no-psqlrc --quiet --tuples-only --no-align --field-separator ' ' \
  --set ON_ERROR_STOP=1 --file "${backup_dir}/table-counts.sql"
elapsed=$(($(date +%s) - started))
printf 'restore: %s restored into %s/%s in %s s (NFR-9 limit: 1800 s)\n' "$(basename -- "$dump")" "$namespace" "$database" "$elapsed"
[ "$elapsed" -le 1800 ] || die 'the restore took longer than the NFR-9 limit of 30 minutes'
if [ "$database" = taskoid ]; then
  printf 'restore: run bootstrap-roles.sh --grants-only, then scale the workloads back up\n'
else
  printf 'restore: drop the scratch database %s when the rehearsal is recorded\n' "$database"
fi
