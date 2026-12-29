#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: rollback-cutover.sh --context <kube context> --digest sha256:<digest> --sha <commit> --params <file> [--with-tailnet | --without-tailnet | --own-accounts]

Makes the instant rollback durable. Run it inside a clean clone of the
production repository while the Kustomization taskoid-app is suspended, and
promote nothing else until it ends. It scales taskoid-web to zero, promotes the
baseline stage, waits until Flux has applied that commit to taskoid-data and
taskoid-migrate, resumes taskoid-app, waits for zero web replicas and runs the
outside probe. The first failure ends it: it suspends taskoid-app and scales
taskoid-web to zero again, and prints whether that is confirmed.
Pass --with-tailnet when the tailnet listener is in use. Removing an existing
listener requires --without-tailnet; omission is refused by promote.sh. Pass
--own-accounts when the instance runs --auth-stage own-accounts: it promotes
that stage stopped instead of the baseline.
USAGE
  exit 2
}

die() {
  printf 'rollback-cutover: %s\n' "$*" >&2
  exit 1
}

context=''
digest=''
release_sha=''
params=''
with_tailnet=''
without_tailnet=''
own_accounts=''
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --digest) [ $# -ge 2 ] || usage; digest="$2"; shift 2 ;;
    --sha) [ $# -ge 2 ] || usage; release_sha="$2"; shift 2 ;;
    --params) [ $# -ge 2 ] || usage; params="$2"; shift 2 ;;
    --with-tailnet) with_tailnet=1; shift ;;
    --without-tailnet) without_tailnet=1; shift ;;
    --own-accounts) own_accounts=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$context" ] && [ -n "$digest" ] && [ -n "$release_sha" ] && [ -n "$params" ] || usage
[ -z "$with_tailnet" ] || [ -z "$without_tailnet" ] || usage
[ -z "$with_tailnet" ] || [ -z "$own_accounts" ] || usage
[ -z "$without_tailnet" ] || [ -z "$own_accounts" ] || usage
for tool in flux git kubectl pnpm; do
  command -v "$tool" >/dev/null 2>&1 || die "${tool} is missing"
done
sh_quote() {
  printf "'%s'" "$(printf '%s\n' "$1" | sed "s/'/'\\\\''/g")"
}

case "$params" in -*) params="./${params}" ;; esac
[ -f "$params" ] && [ -r "$params" ] || die "cannot read the parameter file ${params}; it must be a regular file"
params_dir="$(cd -- "$(dirname -- "$params")" && pwd)"
params_arg="${params_dir%/}/$(basename -- "$params")"
params_copy=''
trap 'trap "" HUP INT TERM; rm -f -- "$params_copy"' EXIT
trap 'trap "" HUP INT TERM; rm -f -- "$params_copy"; exit 1' HUP INT TERM
params_copy="$(trap '' HUP INT TERM; mktemp "${TMPDIR:-/tmp}/taskoid-rollback.XXXXXX")"
cat <"$params" >"$params_copy" || die "cannot read the parameter file ${params}"
params="$params_copy"
params_text="$(env LC_ALL=C tr -d '\000' <"$params" && printf 'x')" &&
  printf '%s' "${params_text%x}" | cmp -s - "$params" ||
  die 'the parameter file contains a NUL byte or cannot be checked'
host="$(sed -n 's/^TASKOID_HOST=//p' "$params")"
[ -n "$host" ] || die 'the parameter file has no TASKOID_HOST'

scripts="$(cd -- "$(dirname -- "$0")" && pwd)"
taskoid_root="$(git -C "$scripts" rev-parse --show-toplevel)"

kustomization() {
  kubectl --context "$context" --namespace taskoid-gitops get kustomizations.kustomize.toolkit.fluxcd.io "$1" --output "jsonpath=$2"
}

attempts=120
wait_until() {
  attempt=0
  until "$@"; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt "$attempts" ] || return 1
    sleep 5
  done
}

applied() {
  revision="$(kustomization "$1" '{.status.lastAppliedRevision} {.status.conditions[?(@.type=="Ready")].status}')" || return 1
  [ "$revision" = "main@sha1:${commit} True" ]
}

web_is_stopped() {
  replicas="$(kubectl --context "$context" --namespace taskoid get deployment taskoid-web --output 'jsonpath={.spec.replicas} {.status.replicas}')" || return 1
  case "$replicas" in
    '0 ' | '0 0') ;;
    *) return 1 ;;
  esac
}

stop_app() {
  flux --context "$context" suspend kustomization taskoid-app --namespace taskoid-gitops &&
    kubectl --context "$context" --namespace taskoid scale deployment taskoid-web --replicas=0 &&
    wait_until web_is_stopped
}

on_exit() {
  status=${1:-$?}
  trap '' HUP INT TERM
  trap - EXIT
  set +e
  rm -f -- "$params_copy"
  trap - HUP INT TERM
  [ "$status" -ne 0 ] || exit 0
  printf 'rollback-cutover: failed, stopping the public app again; its state is unverified until that succeeds\n' >&2
  attempts=24
  if stop_app; then
    printf 'rollback-cutover: stopped, taskoid-app is suspended and taskoid-web has zero replicas\n' >&2
  else
    cat >&2 <<STATE
rollback-cutover: stopped, the state of taskoid-app is unverified. Before you retry, run both instant rollback commands again:
  flux --context ${context} suspend kustomization taskoid-app -n taskoid-gitops &&
  kubectl --context ${context} -n taskoid scale deployment taskoid-web --replicas=0
STATE
  fi
  exit "$status"
}

require_main() {
  remote_main="$(git ls-remote origin refs/heads/main)" ||
    die "main of the production repository is not confirmed at ${commit}"
  [ "$(printf '%s\n' "$remote_main" | cut -f 1)" = "$commit" ] ||
    die "main of the production repository is not confirmed at ${commit}"
}

while_main_is_unchanged() {
  require_main
  "$@"
}

suspended="$(kustomization taskoid-app '{.spec.suspend}')"
[ "$suspended" = true ] || die 'the Kustomization taskoid-app is not suspended; run the instant rollback first'
trap on_exit EXIT
trap 'on_exit 1' HUP INT TERM

stop_app || die 'taskoid-web is not confirmed at zero replicas'

stage='baseline'
[ -z "$own_accounts" ] || stage='own-accounts'
if [ -n "$own_accounts" ]; then
  target_root="$(git rev-parse --show-toplevel 2>/dev/null)" || target_root=''
  if [ -n "$target_root" ] && [ -f "${target_root}/clusters/prod-1/taskoid/app/tailnet.yaml" ]; then
    promote_cmd="$(sh_quote "${scripts}/promote.sh") --digest $(sh_quote "$digest") --sha $(sh_quote "$release_sha") --params $(sh_quote "$params_arg") --auth-stage own-accounts --stopped --without-tailnet"
    die "an existing tailnet listener would be pruned; rollback-cutover.sh --own-accounts does not remove it. Run this in the production clone, then run the same rollback command again:
  ${promote_cmd}"
  fi
fi
"${scripts}/promote.sh" --digest "$digest" --sha "$release_sha" --params "$params" --auth-stage "$stage" ${own_accounts:+--stopped} ${with_tailnet:+--with-tailnet} ${without_tailnet:+--without-tailnet}
commit="$(git rev-parse HEAD)"
require_main

for name in taskoid-data taskoid-migrate; do
  printf 'rollback-cutover: waiting for %s at %s\n' "$name" "$commit"
  wait_until applied "$name" || die "${name} is not ready at ${commit}; read ops/k8s/scripts/readback.sh --context ${context}"
done

require_main
flux --context "$context" resume kustomization taskoid-app --namespace taskoid-gitops || die 'the resume of taskoid-app is not confirmed'
wait_until while_main_is_unchanged applied taskoid-app || die "taskoid-app is not ready at ${commit}"
wait_until while_main_is_unchanged web_is_stopped || die 'taskoid-web still has replicas'
printf 'rollback-cutover: taskoid-app is ready at %s with zero web replicas\n' "$commit"
probe_status=0
pnpm --dir "$taskoid_root" run k8s:rollback-drill -- ${own_accounts:+--auth-stage own-accounts} --probe "https://${host}" || probe_status=$?
require_main
[ "$probe_status" -eq 0 ] || die 'the outside probe failed'
printf 'rollback-cutover: done, main is still at %s\n' "$commit"
