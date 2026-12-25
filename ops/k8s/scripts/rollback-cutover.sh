#!/bin/sh
set -eu

usage() {
  cat >&2 <<'USAGE'
Usage: rollback-cutover.sh --context <kube context> --digest sha256:<digest> --sha <commit> --params <file> [--with-tailnet]

Makes the instant rollback durable. Run it inside a clean clone of the
production repository while the Kustomization taskoid-app is suspended, and
promote nothing else until it ends. It scales taskoid-web to zero, promotes the
baseline stage, waits until Flux has applied that commit to taskoid-data and
taskoid-migrate, resumes taskoid-app, waits for zero web replicas and runs the
outside probe. The first failure stops it and prints what to do before a retry.
Pass --with-tailnet when the tailnet listener is in use, otherwise Flux deletes
it.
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
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --digest) [ $# -ge 2 ] || usage; digest="$2"; shift 2 ;;
    --sha) [ $# -ge 2 ] || usage; release_sha="$2"; shift 2 ;;
    --params) [ $# -ge 2 ] || usage; params="$2"; shift 2 ;;
    --with-tailnet) with_tailnet=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$context" ] && [ -n "$digest" ] && [ -n "$release_sha" ] && [ -n "$params" ] || usage
for tool in flux git kubectl pnpm; do
  command -v "$tool" >/dev/null 2>&1 || die "${tool} is missing"
done
[ -r "$params" ] || die "cannot read the parameter file ${params}"
host="$(sed -n 's/^TASKOID_HOST=//p' "$params")"
[ -n "$host" ] || die 'the parameter file has no TASKOID_HOST'

scripts="$(cd -- "$(dirname -- "$0")" && pwd)"
taskoid_root="$(git -C "$scripts" rev-parse --show-toplevel)"

kustomization() {
  kubectl --context "$context" --namespace taskoid-gitops get kustomizations.kustomize.toolkit.fluxcd.io "$1" --output "jsonpath=$2"
}

wait_until() {
  attempt=0
  until "$@"; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 120 ] || return 1
    sleep 5
  done
}

applied() {
  [ "$(kustomization "$1" '{.status.lastAppliedRevision} {.status.conditions[?(@.type=="Ready")].status}')" = "main@sha1:${commit} True" ]
}

web_is_stopped() {
  case "$(kubectl --context "$context" --namespace taskoid get deployment taskoid-web --output 'jsonpath={.spec.replicas} {.status.replicas}')" in
    '0 ' | '0 0') ;;
    *) return 1 ;;
  esac
}

stop_web() {
  kubectl --context "$context" --namespace taskoid scale deployment taskoid-web --replicas=0 || die 'cannot scale taskoid-web to zero'
  wait_until web_is_stopped || die 'taskoid-web still has replicas'
}

main_is_at_commit() {
  [ "$(git ls-remote origin refs/heads/main | cut -f 1)" = "$commit" ]
}

while_main_is_unchanged() {
  if ! main_is_at_commit; then
    flux --context "$context" suspend kustomization taskoid-app --namespace taskoid-gitops || die 'cannot suspend taskoid-app'
    stop_web
    app_state='taskoid-app is suspended again and taskoid-web has zero replicas'
    die "main of the production repository is no longer confirmed at ${commit}"
  fi
  "$@"
}

suspended="$(kustomization taskoid-app '{.spec.suspend}')"
[ "$suspended" = true ] || die 'the Kustomization taskoid-app is not suspended; run the instant rollback first'
app_state='taskoid-app is still suspended, but taskoid-web is not confirmed at zero replicas'
trap 'status=$?; [ "$status" -eq 0 ] || printf "rollback-cutover: stopped, %s\n" "$app_state" >&2' EXIT
trap 'exit 1' HUP INT TERM

stop_web
app_state='taskoid-app is still suspended and taskoid-web has zero replicas'

"${scripts}/promote.sh" --digest "$digest" --sha "$release_sha" --params "$params" --auth-stage baseline ${with_tailnet:+--with-tailnet}
commit="$(git rev-parse HEAD)"
main_is_at_commit || die "main of the production repository is not at ${commit}, so Flux cannot apply it"

for name in taskoid-data taskoid-migrate; do
  printf 'rollback-cutover: waiting for %s at %s\n' "$name" "$commit"
  wait_until applied "$name" || die "${name} is not ready at ${commit}; read ops/k8s/scripts/readback.sh --context ${context}"
done

main_is_at_commit || die "main of the production repository is no longer confirmed at ${commit}"
app_state="the state of taskoid-app is unverified. Before you retry, run both instant rollback commands again:
  flux --context ${context} suspend kustomization taskoid-app -n taskoid-gitops &&
  kubectl --context ${context} -n taskoid scale deployment taskoid-web --replicas=0"
flux --context "$context" resume kustomization taskoid-app --namespace taskoid-gitops
wait_until while_main_is_unchanged applied taskoid-app || die "taskoid-app is not ready at ${commit}"
wait_until while_main_is_unchanged web_is_stopped || die 'taskoid-web still has replicas'
printf 'rollback-cutover: taskoid-app is ready at %s with zero web replicas\n' "$commit"
pnpm --dir "$taskoid_root" run k8s:rollback-drill -- --probe "https://${host}"
while_main_is_unchanged printf 'rollback-cutover: done, main is still at %s\n' "$commit"
