#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: KUBECONFIG=<test-1 kubeconfig> generate-throwaway-secrets.sh [--namespace taskoid-rehearsal]

Generates random throwaway values and creates the rehearsal Secrets from stdin.
Works only in a namespace named taskoid-rehearsal*, never with production
values. Off-site storage keys are left out: the rehearsal sets its own
S3_* keys for a throwaway bucket.
USAGE
  exit 2
}

die() {
  printf 'throwaway-secrets: %s\n' "$*" >&2
  exit 1
}

random_hex() {
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
}

encode() {
  printf '%s' "$1" | base64 | tr -d '\n'
}

namespace='taskoid-rehearsal'
while [ $# -gt 0 ]; do
  case "$1" in
    --namespace) [ $# -ge 2 ] || usage; namespace="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "${KUBECONFIG:-}" ] || die 'set KUBECONFIG explicitly to the test-1 kubeconfig'
case "$namespace" in
  taskoid-rehearsal*) ;;
  *) die "refusing the namespace ${namespace}: only taskoid-rehearsal* is allowed" ;;
esac
command -v kubectl >/dev/null 2>&1 || die 'kubectl is missing'

create() {
  target="$1"
  name="$2"
  shift 2
  data=''
  while [ $# -gt 0 ]; do
    data="${data}${data:+,}\"$1\":\"$(encode "$2")\""
    shift 2
  done
  printf '{"apiVersion":"v1","kind":"Secret","type":"Opaque","metadata":{"name":"%s","namespace":"%s"},"data":{%s}}\n' \
    "$name" "$target" "$data" | kubectl apply --server-side --field-manager taskoid-throwaway-secrets -f - >/dev/null
  printf 'created %s/%s\n' "$target" "$name"
}

admin="$(random_hex)"
app="$(random_hex)"
migrator="$(random_hex)"
backup="$(random_hex)"
passphrase="$(random_hex)"
host="taskoid-postgres.${namespace}.svc.cluster.local"

create "$namespace" taskoid-postgres \
  POSTGRES_PASSWORD "$admin" APP_ROLE_PASSWORD "$app" MIGRATOR_ROLE_PASSWORD "$migrator" BACKUP_ROLE_PASSWORD "$backup"
create "$namespace" taskoid-app-env \
  BETTER_AUTH_SECRET "$(random_hex)" \
  DATABASE_URL "postgres://taskoid_app:${app}@${host}:5432/taskoid" \
  TOGETHER_OIDC_CLIENT_SECRET "$(random_hex)"
create "$namespace" taskoid-migrate-env \
  DATABASE_URL "postgres://taskoid_migrator:${migrator}@${host}:5432/taskoid"
create "$namespace" taskoid-backup-secrets PGPASSWORD "$backup" backup-passphrase "$passphrase"
create "${namespace}-drill" taskoid-drill-secrets backup-passphrase "$passphrase"
