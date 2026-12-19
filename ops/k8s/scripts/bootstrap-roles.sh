#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: bootstrap-roles.sh --context <kube context> [--namespace <namespace>] [--database <database>] [--grants-only]

Creates the database roles, sets their passwords from the taskoid-postgres
Secret and grants their rights. Convergent: safe to run again. --grants-only
skips the passwords (used after a restore).
USAGE
  exit 2
}

die() {
  printf 'bootstrap-roles: %s\n' "$*" >&2
  exit 1
}

password_statement() {
  role="$1"
  key="$2"
  hex="$(kubectl --context "$context" --namespace "$namespace" get secret taskoid-postgres \
    --output "jsonpath={.data.${key}}" | base64 -d | od -An -tx1 | tr -d ' \n')"
  [ -n "$hex" ] || die "the key ${key} of ${namespace}/taskoid-postgres is missing or empty"
  printf "SELECT format('ALTER ROLE %%I PASSWORD %%L', '%s', convert_from(decode('%s', 'hex'), 'UTF8'))\n\\\\gexec\n" "$role" "$hex"
}

context=''
namespace='taskoid'
database='taskoid'
grants_only=''
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --namespace) [ $# -ge 2 ] || usage; namespace="$2"; shift 2 ;;
    --database) [ $# -ge 2 ] || usage; database="$2"; shift 2 ;;
    --grants-only) grants_only=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$context" ] || usage
case "$database" in
  '' | [!A-Za-z_]* | *[!A-Za-z0-9_]*) die "refusing unsafe database name '${database}'" ;;
esac
command -v kubectl >/dev/null 2>&1 || die 'kubectl is missing'

script_dir="$(cd "$(dirname -- "$0")" && pwd)"
[ -r "${script_dir}/database-roles.sql" ] || die 'database-roles.sql is missing next to this script'
passwords=''
if [ -z "$grants_only" ]; then
  app_password="$(password_statement taskoid_app APP_ROLE_PASSWORD)"
  migrator_password="$(password_statement taskoid_migrator MIGRATOR_ROLE_PASSWORD)"
  backup_password="$(password_statement taskoid_backup BACKUP_ROLE_PASSWORD)"
  passwords="${app_password}
${migrator_password}
${backup_password}"
fi
{
  cat "${script_dir}/database-roles.sql"
  printf '%s\n' "$passwords"
} | kubectl --context "$context" --namespace "$namespace" exec --stdin taskoid-postgres-0 --container postgres -- \
  psql --no-psqlrc --quiet --username taskoid_admin --dbname "$database" --file - >/dev/null
printf 'bootstrap-roles: roles and grants are in place in %s/%s\n' "$namespace" "$database"
