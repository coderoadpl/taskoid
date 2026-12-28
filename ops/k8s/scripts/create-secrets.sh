#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: create-secrets.sh --context <kube context> [--with-tailnet | --own-accounts] [--only <namespace>/<secret>]
       create-secrets.sh --list [--with-tailnet | --own-accounts]

Reads every value through the password manager CLI and pipes it to kubectl on
stdin. Item reference: op://$TASKOID_OP_VAULT/<prefix>.<namespace>.<secret>/<key>
with <prefix> from TASKOID_OP_ITEM_PREFIX (default prod-1).
--own-accounts leaves TOGETHER_OIDC_CLIENT_SECRET out, for --auth-stage own-accounts.
TASKOID_APP_ENV_OPTIONAL_KEYS adds optional keys to taskoid-app-env (SENTRY_DSN).
USAGE
  exit 2
}

die() {
  printf 'create-secrets: %s\n' "$*" >&2
  exit 1
}

contract() {
  printf 'taskoid taskoid-app-env Opaque BETTER_AUTH_SECRET DATABASE_URL%s TOKEN_PEPPERS%s\n' "$together_key" "$optional_app_keys"
  printf 'taskoid taskoid-migrate-env Opaque DATABASE_URL\n'
  printf 'taskoid taskoid-registry kubernetes.io/dockerconfigjson .dockerconfigjson\n'
  printf 'taskoid-gitops taskoid-git Opaque identity identity.pub known_hosts\n'
  printf 'taskoid-gitops taskoid-release-signers Opaque owner.asc\n'
  if [ -n "$with_tailnet" ]; then
    printf 'taskoid taskoid-tailscale-auth Opaque TS_AUTHKEY\n'
  fi
}

apply_secret() {
  namespace="$1"
  name="$2"
  type="$3"
  shift 3
  data=''
  for key in "$@"; do
    reference="op://${vault}/${item_prefix}.${namespace}.${name}/${key}"
    encoded="$("$reader" read --no-newline "$reference" | base64 | tr -d '\n')"
    [ -n "$encoded" ] || die "cannot read ${reference}, or it is empty"
    data="${data}${data:+,}\"${key}\":\"${encoded}\""
  done
  printf '{"apiVersion":"v1","kind":"Secret","type":"%s","metadata":{"name":"%s","namespace":"%s"},"data":{%s}}\n' \
    "$type" "$name" "$namespace" "$data" |
    kubectl --context "$context" apply --server-side --field-manager taskoid-create-secrets -f - >/dev/null
  printf 'applied %s/%s: %s\n' "$namespace" "$name" "$*"
}

ensure_tailscale_state() {
  if kubectl --context "$context" --namespace taskoid get secret taskoid-tailscale-state >/dev/null 2>&1; then
    printf 'kept taskoid/taskoid-tailscale-state (managed by the sidecar)\n'
    return
  fi
  printf '{"apiVersion":"v1","kind":"Secret","type":"Opaque","metadata":{"name":"taskoid-tailscale-state","namespace":"taskoid"}}\n' |
    kubectl --context "$context" create -f - >/dev/null
  printf 'created empty taskoid/taskoid-tailscale-state\n'
}

context=''
only=''
list=''
with_tailnet=''
together_key=' TOGETHER_OIDC_CLIENT_SECRET'
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --only) [ $# -ge 2 ] || usage; only="$2"; shift 2 ;;
    --with-tailnet) with_tailnet=1; shift ;;
    --own-accounts) together_key=''; shift ;;
    --list) list=1; shift ;;
    *) usage ;;
  esac
done
[ -z "$with_tailnet" ] || [ -n "$together_key" ] || usage

optional_app_keys=''
for key in ${TASKOID_APP_ENV_OPTIONAL_KEYS:-}; do
  case "$key" in
    SENTRY_DSN) optional_app_keys="${optional_app_keys} ${key}" ;;
    *) die "TASKOID_APP_ENV_OPTIONAL_KEYS names an unknown key: $key" ;;
  esac
done

if [ -n "$list" ]; then
  contract | while read -r namespace name type keys; do
    for key in $keys; do
      printf '%s/%s %s\n' "$namespace" "$name" "$key"
    done
  done
  exit 0
fi

[ -n "$context" ] || usage
vault="${TASKOID_OP_VAULT:-}"
[ -n "$vault" ] || die 'TASKOID_OP_VAULT is required: the password manager vault that holds the items'
item_prefix="${TASKOID_OP_ITEM_PREFIX:-prod-1}"
reader="${TASKOID_SECRET_READER:-op}"
command -v "$reader" >/dev/null 2>&1 || die "the password manager CLI is missing: $reader"
command -v kubectl >/dev/null 2>&1 || die 'kubectl is missing'

matched=''
while read -r namespace name type keys; do
  [ -z "$only" ] || [ "$only" = "${namespace}/${name}" ] || continue
  matched=1
  set -f
  apply_secret "$namespace" "$name" "$type" $keys
  set +f
done <<CONTRACT
$(contract)
CONTRACT
[ -n "$matched" ] || die "no secret in the contract is named ${only}"

if [ -n "$with_tailnet" ] && [ -z "$only" ]; then
  ensure_tailscale_state
fi
