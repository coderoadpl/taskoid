#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: database-shell.sh --context <kube context> [--namespace <namespace>] [--restore | -- <command> [argument]...]

Runs one command next to a managed database, in a throwaway pod with the
PostgreSQL 17 client, and deletes the pod afterwards. Standard input goes to the
command. Without a command it runs psql as the migration role and stops at the
first error. --restore runs pg_restore atomically without ownership or grants.
Credentials use a mounted URI and a private password file, never client arguments
or environment. Custom commands find the URI file at $DATABASE_URL_FILE.
USAGE
  exit 2
}

die() {
  printf 'database-shell: %s\n' "$*" >&2
  exit 1
}

in_namespace() {
  kubectl --context "$context" --namespace "$namespace" "$@"
}

context=''
namespace='taskoid'
restore=false
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --namespace) [ $# -ge 2 ] || usage; namespace="$2"; shift 2 ;;
    --restore) restore=true; shift ;;
    --) shift; [ $# -gt 0 ] || usage; break ;;
    *) usage ;;
  esac
done
[ -n "$context" ] && [ -n "$namespace" ] || usage
command -v kubectl >/dev/null 2>&1 || die 'kubectl is missing'
client_helper="$(dirname "$0")/database-client.pl"
[ -r "$client_helper" ] || die 'database-client.pl is missing'
needs_helper=false
if [ "$restore" = true ]; then
  needs_helper=true
  [ $# -eq 0 ] || usage
  set -- perl /tmp/taskoid-database-client.pl pg_restore --no-owner --no-privileges --exit-on-error --single-transaction
elif [ $# -eq 0 ]; then
  needs_helper=true
  set -- perl /tmp/taskoid-database-client.pl psql --no-psqlrc --set ON_ERROR_STOP=1
fi

pod="$(in_namespace create --output name --filename - <<'EOF_POD'
apiVersion: v1
kind: Pod
metadata:
  generateName: taskoid-database-shell-
  labels:
    app.kubernetes.io/name: taskoid
    app.kubernetes.io/component: database-shell
    taskoid/db-client: "true"
spec:
  restartPolicy: Never
  activeDeadlineSeconds: 3600
  automountServiceAccountToken: false
  enableServiceLinks: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 999
    runAsGroup: 999
    fsGroup: 999
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: client
      image: docker.io/library/postgres@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
      command: ["sleep", "3600"]
      env:
        - name: HOME
          value: /tmp
        - name: DATABASE_URL_FILE
          value: /database-auth/DATABASE_URL
      resources:
        requests: { cpu: 50m, memory: 64Mi, ephemeral-storage: 64Mi }
        limits: { cpu: 500m, memory: 256Mi, ephemeral-storage: 256Mi }
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
      volumeMounts:
        - name: tmp
          mountPath: /tmp
        - name: database-auth
          mountPath: /database-auth
          readOnly: true
        - name: database-ca
          mountPath: /database-ca
          readOnly: true
  volumes:
    - name: tmp
      emptyDir:
        medium: Memory
        sizeLimit: 128Mi
    - name: database-auth
      secret:
        secretName: taskoid-migrate-env
        defaultMode: 288
        items:
          - key: DATABASE_URL
            path: DATABASE_URL
    - name: database-ca
      configMap:
        name: taskoid-database-ca
        optional: true
EOF_POD
)" || die "cannot create the pod in ${namespace}"

cleanup() {
  in_namespace delete "$pod" --wait=false --grace-period=0 >/dev/null 2>&1 ||
    printf 'database-shell: delete %s/%s by hand\n' "$namespace" "$pod" >&2
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

in_namespace wait --for=condition=Ready --timeout=180s "$pod" >/dev/null || die "${pod} did not start"
if [ "$needs_helper" = true ]; then
  in_namespace exec --stdin "$pod" --container client -- sh -c 'umask 077; cat > /tmp/taskoid-database-client.pl' < "$client_helper" || die 'cannot install the client helper'
fi
in_namespace exec --stdin "$pod" --container client -- "$@"
