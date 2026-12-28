#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: password-link.sh --context <kube context> --email <email> [--namespace <namespace>]

Prints a link that sets the password of an existing account: the first one after
first-account.sh, or a new one while the instance sends no mail. The link works
once, for 15 minutes, and replaces every earlier link. Using it signs the
account out everywhere. It runs inside the running taskoid-web pod, so the link
reaches this terminal only, not the logs of a pod. Do not paste it anywhere.
USAGE
  exit 2
}

die() {
  printf 'password-link: %s\n' "$*" >&2
  exit 1
}

context=''
namespace='taskoid'
email=''
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --namespace) [ $# -ge 2 ] || usage; namespace="$2"; shift 2 ;;
    --email) [ $# -ge 2 ] || usage; email="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$context" ] && [ -n "$namespace" ] && [ -n "$email" ] || usage
command -v kubectl >/dev/null 2>&1 || die 'kubectl is missing'

ready="$(kubectl --context "$context" --namespace "$namespace" get deployment taskoid-web --output 'jsonpath={.status.readyReplicas}')" ||
  die "cannot read the Deployment ${namespace}/taskoid-web"
case "$ready" in
  '' | 0) die "the Deployment ${namespace}/taskoid-web has no ready pod; the link would not open" ;;
esac
kubectl --context "$context" --namespace "$namespace" exec deployment/taskoid-web --container app -- \
  node server/adapters/db/password-link.js "$email"
