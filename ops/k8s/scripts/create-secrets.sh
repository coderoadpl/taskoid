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
  item_name="${item_prefix}.${namespace}.${name}"
  data=''
  for key in "$@"; do
    reference="op://${vault}/${item_name}/${key}"
    : >"$err_file"
    read_status=0
    raw="$("$reader" read --no-newline "$reference" 2>"$err_file" && printf 'x')" || read_status=$?
    if [ "$read_status" -ne 0 ]; then
      if [ "${namespace}/${name}" = 'taskoid/taskoid-registry' ] && is_absent_item_error "$item_name" "$err_file"; then
        printf 'skipped %s/%s: optional item %s is absent from vault %s (public image needs no pull Secret)\n' \
          "$namespace" "$name" "$item_name" "$vault"
        return 0
      fi
      die "cannot read ${reference}, or it is empty"
    fi
    value="${raw%x}"
    [ -n "$value" ] || die "cannot read ${reference}, or it is empty"
    if [ "$key" = DATABASE_URL ]; then
      validate_database_url "$value" ||
        die "${namespace}/${name} ${key} (${reference}) must be a postgres:// or postgresql:// URL with sslmode=verify-full and sslrootcert=/database-ca/ca.crt"
    fi
    encoded="$(printf '%s' "$value" | base64 | tr -d '\n')"
    [ -n "$encoded" ] || die "cannot read ${reference}, or it is empty"
    data="${data}${data:+,}\"${key}\":\"${encoded}\""
  done
  printf '{"apiVersion":"v1","kind":"Secret","type":"%s","metadata":{"name":"%s","namespace":"%s"},"data":{%s}}\n' \
    "$type" "$name" "$namespace" "$data" |
    kubectl --context "$context" apply --server-side --field-manager taskoid-create-secrets -f - >/dev/null
  printf 'applied %s/%s: %s\n' "$namespace" "$name" "$*"
}

is_absent_item_error() {
  grep -Fq "\"${1}\" isn't an item" "$2" ||
    grep -Fq "item \"${1}\" not found" "$2" ||
    grep -Fq "could not find item \"${1}\"" "$2"
}

validate_database_url() {
  nl='
'
  case "$1" in
    *"$nl"*) return 1 ;;
  esac
  printf '%s' "$1" | env LC_ALL=C awk '
    function hexval(ch,    i) {
      i = index("0123456789abcdef", tolower(ch))
      return i - 1
    }
    function decode(s,    out, i, n, c, h1, h2, code) {
      out = ""
      n = length(s)
      for (i = 1; i <= n; i++) {
        c = substr(s, i, 1)
        if (c == "+") {
          out = out " "
        } else if (c == "%") {
          if (i + 2 > n) { bad = 1; return "" }
          h1 = hexval(substr(s, i + 1, 1))
          h2 = hexval(substr(s, i + 2, 1))
          if (h1 < 0 || h2 < 0) { bad = 1; return "" }
          code = h1 * 16 + h2
          if (code == 0) { bad = 1; return "" }
          out = out sprintf("%c", code)
          i += 2
        } else {
          out = out c
        }
      }
      return out
    }
    {
      lines++
      if (lines > 1) { bad = 1; exit 1 }
      url = $0
      if (url ~ /[[:space:]#]/) { bad = 1; exit 1 }
      if (substr(url, 1, 11) == "postgres://") {
        rest = substr(url, 12)
      } else if (substr(url, 1, 13) == "postgresql://") {
        rest = substr(url, 14)
      } else {
        bad = 1; exit 1
      }
      qpos = index(rest, "?")
      if (qpos <= 1) { bad = 1; exit 1 }
      before_q = substr(rest, 1, qpos - 1)
      query = substr(rest, qpos + 1)
      spos = index(before_q, "/")
      if (spos <= 1 || spos >= length(before_q)) { bad = 1; exit 1 }
      authority = substr(before_q, 1, spos - 1)
      hostpart = authority
      while ((atpos = index(hostpart, "@")) > 0) {
        hostpart = substr(hostpart, atpos + 1)
      }
      if (hostpart == "" || substr(hostpart, 1, 1) == ":" || tolower(substr(hostpart, 1, 3)) == "%2f") {
        bad = 1; exit 1
      }
      n = split(query, pairs, "&")
      for (i = 1; i <= n; i++) {
        if (pairs[i] == "") continue
        eq = index(pairs[i], "=")
        if (eq > 0) {
          raw_k = substr(pairs[i], 1, eq - 1)
          raw_v = substr(pairs[i], eq + 1)
        } else {
          raw_k = pairs[i]
          raw_v = ""
        }
        k = decode(raw_k)
        v = decode(raw_v)
        if (bad) exit 1
        kl = tolower(k)
        if (kl == "sslmode") {
          if (k != "sslmode") { bad = 1; exit 1 }
          sslmode_n++
          if (sslmode_n > 1 || v != "verify-full") { bad = 1; exit 1 }
        } else if (kl == "sslrootcert") {
          if (k != "sslrootcert") { bad = 1; exit 1 }
          sslrootcert_n++
          if (sslrootcert_n > 1 || v != "/database-ca/ca.crt") { bad = 1; exit 1 }
        } else if (kl == "ssl" || kl == "uselibpqcompat" || kl == "service" || kl == "servicefile") {
          bad = 1; exit 1
        } else if (kl == "host") {
          if (substr(v, 1, 1) == "/") { bad = 1; exit 1 }
        }
      }
    }
    END {
      if (lines != 1 || bad || sslmode_n != 1 || sslrootcert_n != 1) exit 1
    }
  '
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

err_file=''
trap 'trap "" HUP INT TERM; rm -f -- "$err_file"' EXIT
trap 'trap "" HUP INT TERM; rm -f -- "$err_file"; exit 1' HUP INT TERM
err_file="$(trap '' HUP INT TERM; mktemp "${TMPDIR:-/tmp}/taskoid-create-secrets.XXXXXX")"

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
