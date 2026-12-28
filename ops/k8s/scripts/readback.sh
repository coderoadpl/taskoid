#!/bin/sh
set -eu

usage() {
  cat >&2 <<'USAGE'
Usage: readback.sh --context <kube context>

Prints the state of the deployment with read-only requests.
USAGE
  exit 2
}

section() {
  printf '\n== %s ==\n' "$1"
}

context=''
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$context" ] || usage

k() {
  kubectl --context "$context" "$@"
}

section 'Flux source and Kustomizations (taskoid-gitops)'
k --namespace taskoid-gitops get gitrepositories.source.toolkit.fluxcd.io,kustomizations.kustomize.toolkit.fluxcd.io \
  --output 'custom-columns=KIND:.kind,NAME:.metadata.name,SUSPENDED:.spec.suspend,READY:.status.conditions[?(@.type=="Ready")].status,REVISION:.status.lastAppliedRevision,ARTIFACT:.status.artifact.revision'

section 'Pods and image digests (taskoid)'
k --namespace taskoid get pods \
  --output 'custom-columns=POD:.metadata.name,PHASE:.status.phase,READY:.status.containerStatuses[*].ready,RESTARTS:.status.containerStatuses[*].restartCount,IMAGES:.status.containerStatuses[*].imageID'

section 'Migrate job (taskoid)'
k --namespace taskoid get jobs \
  --output 'custom-columns=JOB:.metadata.name,SUCCEEDED:.status.succeeded,FAILED:.status.failed,STARTED:.status.startTime,COMPLETED:.status.completionTime'

section 'Certificate (taskoid)'
k --namespace taskoid get certificates.cert-manager.io \
  --output 'custom-columns=CERTIFICATE:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,NOT_AFTER:.status.notAfter,RENEWAL:.status.renewalTime'
