#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: PASSPHRASE_FILE=<file> RESTORE_CONFIRM=<database> restore.sh --context <kube context> --dump <file.dump.gpg>
                  [--database <database>] [--namespace <namespace>] [--local-port <port>]
                  [--without-flux] (only for taskoid-rehearsal namespaces)

Timed restore of one encrypted dump into the cluster database through a local
port-forward. The default target is the scratch database taskoid_rehearsal; a
restore into the live database (taskoid) needs the web and tailnet workloads
scaled to zero and drained first, all Jobs terminal and backups suspended.
Flux app/data/migrate must be suspended and settled until grants are restored.
Use --without-flux only for a directly applied rehearsal stack. The sidecar <file>.sha256 must sit next to the dump.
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
without_flux=''
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --dump) [ $# -ge 2 ] || usage; dump="$2"; shift 2 ;;
    --database) [ $# -ge 2 ] || usage; database="$2"; shift 2 ;;
    --namespace) [ $# -ge 2 ] || usage; namespace="$2"; shift 2 ;;
    --without-flux) without_flux=1; shift ;;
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
if [ -n "$without_flux" ]; then
  case "$namespace" in taskoid-rehearsal | taskoid-rehearsal-*) ;; *) die '--without-flux is restricted to taskoid-rehearsal namespaces' ;; esac
fi
for tool in kubectl psql pg_restore pg_isready; do
  command -v "$tool" >/dev/null 2>&1 || die "required command is missing: ${tool}"
done

k() {
  kubectl --context "$context" --namespace "$namespace" "$@"
}

# Suspension does not cancel an in-flight reconcile. Refuse until it settles;
# keep all three reconcilers suspended through the separate grants step.
live_restore_guard() {
  if [ -z "$without_flux" ]; then
  for part in app migrate data; do
    state="$(kubectl --context "$context" --namespace taskoid-gitops get kustomizations.kustomize.toolkit.fluxcd.io "taskoid-${part}" \
      --output 'jsonpath={.spec.suspend}{" "}{.status.conditions[?(@.type=="Reconciling")].status}{" "}{.status.conditions[?(@.type=="Reconciling")].reason}')"
    case "$state" in
      'true  ' | 'true False ' | 'true True ProgressingWithRetry') ;;
      *) die "suspend taskoid-${part} in taskoid-gitops and wait for reconciliation to settle before restoring" ;;
    esac
  done
  fi
  suspended="$(k get cronjob taskoid-postgres-backup --output 'jsonpath={.spec.suspend}')"
  [ "$suspended" = true ] || die 'suspend CronJob taskoid-postgres-backup before restoring'
  jobs="$(k get jobs --output 'jsonpath={range .items[*]}{.metadata.name}{"|"}{.status.active}{"|"}{.status.conditions[?(@.type=="Complete")].status}{"|"}{.status.conditions[?(@.type=="Failed")].status}{"\n"}{end}')"
  printf '%s\n' "$jobs" | while IFS='|' read -r name active complete failed; do
    [ -n "$name" ] || continue
    [ -z "$active" ] || [ "$active" = 0 ] || die 'active Jobs remain; restore refused'
    [ "$complete" = True ] || [ "$failed" = True ] || die "Job ${name} is not terminal (it may start or retry); restore refused"
  done
  for workload in taskoid-web taskoid-tailnet; do
    replicas="$(k get deployment "$workload" --ignore-not-found --output 'jsonpath={.spec.replicas}')"
    [ -z "$replicas" ] || [ "$replicas" = 0 ] || die "scale ${workload} to zero before restoring into the live database"
    attempt=0
    while :; do
      replicas="$(k get deployment "$workload" --ignore-not-found --output 'jsonpath={.status.replicas}')"
      [ -n "$replicas" ] && [ "$replicas" != 0 ] || break
      attempt=$((attempt + 1))
      [ "$attempt" -lt 30 ] || die "${workload} still has running replicas; restore refused"
      sleep 2
    done
  done
  attempt=0
  while :; do
    clients="$(k get pods --selector 'taskoid/db-client=true' --field-selector 'status.phase!=Succeeded,status.phase!=Failed' \
      --output 'jsonpath={range .items[*]}{.metadata.name}{" "}{end}')"
    [ -n "$clients" ] || break
    attempt=$((attempt + 1))
    [ "$attempt" -lt 30 ] || die 'database client pods remain; restore refused'
    sleep 2
  done
}

if [ "$database" = taskoid ]; then
  live_restore_guard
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
[ "$database" != taskoid ] || live_restore_guard
started="$(date +%s)"
RESTORE_MODE=direct RESTORE_DATABASE="$database" RESTORE_MAINTENANCE_DB=postgres sh "${backup_dir}/restore.sh" "$dump"
psql --dbname "$database" --no-psqlrc --quiet --tuples-only --no-align --field-separator ' ' \
  --set ON_ERROR_STOP=1 --file "${backup_dir}/table-counts.sql"
elapsed=$(($(date +%s) - started))
printf 'restore: %s restored into %s/%s in %s s (NFR-9 limit: 1800 s)\n' "$(basename -- "$dump")" "$namespace" "$database" "$elapsed"
[ "$elapsed" -le 1800 ] || die 'the restore took longer than the NFR-9 limit of 30 minutes'
if [ "$database" = taskoid ]; then
  printf 'restore: keep Flux and backups suspended; run bootstrap-roles.sh --grants-only before resuming reconcilers, workloads and backups\n'
else
  printf 'restore: drop the scratch database %s when the rehearsal is recorded\n' "$database"
fi
