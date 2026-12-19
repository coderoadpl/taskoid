#!/bin/sh
set -eu

usage() {
  cat >&2 <<'USAGE'
Usage: readback.sh --context <kube context> [--with-usage]

Prints the state of the deployment with read-only requests. --with-usage adds
the volume usage, which needs exec into the database pod.
USAGE
  exit 2
}

section() {
  printf '\n== %s ==\n' "$1"
}

context=''
with_usage=''
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --with-usage) with_usage=1; shift ;;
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

section 'Backup (taskoid)'
k --namespace taskoid get cronjobs \
  --output 'custom-columns=CRONJOB:.metadata.name,SCHEDULE:.spec.schedule,SUSPENDED:.spec.suspend,LAST_SCHEDULE:.status.lastScheduleTime,LAST_SUCCESS:.status.lastSuccessfulTime'

section 'Restore verification (taskoid-drill)'
k --namespace taskoid-drill get cronjobs,jobs \
  --output 'custom-columns=KIND:.kind,NAME:.metadata.name,LAST_SCHEDULE:.status.lastScheduleTime,LAST_SUCCESS:.status.lastSuccessfulTime,SUCCEEDED:.status.succeeded,FAILED:.status.failed'

section 'Volume claims (taskoid)'
k --namespace taskoid get persistentvolumeclaims \
  --output 'custom-columns=CLAIM:.metadata.name,PHASE:.status.phase,CAPACITY:.status.capacity.storage,VOLUME:.spec.volumeName'

section 'Certificate (taskoid)'
k --namespace taskoid get certificates.cert-manager.io \
  --output 'custom-columns=CERTIFICATE:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,NOT_AFTER:.status.notAfter,RENEWAL:.status.renewalTime'

if [ -n "$with_usage" ]; then
  section 'Database volume usage (taskoid)'
  k --namespace taskoid exec taskoid-postgres-0 --container postgres -- df -h /var/lib/postgresql/data
fi
