#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: first-account.sh --context <kube context> --email <email> --name <display name> [--host <TASKOID_HOST>]
                        [--namespace <namespace>]

Creates the owner account and its workspace in an empty database, with the
image of the taskoid-migrate Job. Prints the identifiers the tailnet listener
needs and no secret. A second run with the same email changes nothing and
prints the same identifiers. A database with any other account, or with a
workspace but no account, is refused. --host makes the public web app open this
workspace on that host; --auth-stage own-accounts needs it, cutover sets it by
itself. A later run with --host adds it to an existing first account.
USAGE
  exit 2
}

die() {
  printf 'first-account: %s\n' "$*" >&2
  exit 1
}

in_namespace() {
  kubectl --context "$context" --namespace "$namespace" "$@"
}

log_is_complete() {
  case " $outcome " in
    *' Failed '*) [ -n "$log" ] ;;
    *)
      printf '%s\n' "$log" | grep -q '^TASKOID_TAILSCALE_OWNER_USER_ID=.' &&
        printf '%s\n' "$log" | grep -q '^TASKOID_TAILSCALE_WORKSPACE_ID=.'
      ;;
  esac
}

context=''
namespace='taskoid'
email=''
name=''
host=''
while [ $# -gt 0 ]; do
  case "$1" in
    --context) [ $# -ge 2 ] || usage; context="$2"; shift 2 ;;
    --namespace) [ $# -ge 2 ] || usage; namespace="$2"; shift 2 ;;
    --email) [ $# -ge 2 ] || usage; email="$2"; shift 2 ;;
    --name) [ $# -ge 2 ] || usage; name="$2"; shift 2 ;;
    --host) [ $# -ge 2 ] && [ -n "$2" ] || usage; host="$2"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$context" ] && [ -n "$namespace" ] && [ -n "$email" ] && [ -n "$name" ] || usage
case "$email$name" in
  *[\"\\$]* | *[[:cntrl:]]*) die 'quotes, backslashes, dollar signs and control characters are not accepted in --email or --name' ;;
esac
case "$host" in
  *[!A-Za-z0-9.-]*) die '--host must be a bare host name, without a scheme, port or path' ;;
esac
command -v kubectl >/dev/null 2>&1 || die 'kubectl is missing'

job='taskoid-first-account'
migration="$(in_namespace get job taskoid-migrate --output 'jsonpath={.status.succeeded} {.spec.template.spec.containers[0].image}')"
[ "${migration%% *}" = 1 ] || die "the Job ${namespace}/taskoid-migrate has not succeeded; reconcile it first"
image="${migration#* }"
case "$image" in
  *@sha256:*) ;;
  *) die "the Job ${namespace}/taskoid-migrate does not run an image pinned by digest" ;;
esac

retry_args='the same email'
[ -z "$host" ] || retry_args="the same email and --host ${host}"
interrupted() {
  trap '' HUP INT TERM
  cat >&2 <<RECOVERY || true
first-account: interrupted; Job ${namespace}/${job} may still be in place and may finish if creation succeeded.
Read its log, then delete it before running this again with ${retry_args}:
  kubectl --context ${context} --namespace ${namespace} logs job/${job}
  kubectl --context ${context} --namespace ${namespace} delete job ${job}
RECOVERY
  exit "$1"
}
trap 'interrupted 129' HUP
trap 'interrupted 130' INT
trap 'interrupted 143' TERM

host_variable=''
[ -z "$host" ] || host_variable="
            - name: FIRST_ACCOUNT_HOST
              value: \"${host}\""

in_namespace create --filename - >/dev/null <<EOF_JOB || die "cannot create the Job ${namespace}/${job}; if an earlier run left it behind, read its logs and delete it"
apiVersion: batch/v1
kind: Job
metadata:
  name: ${job}
  labels:
    app.kubernetes.io/name: taskoid
    app.kubernetes.io/component: first-account
spec:
  backoffLimit: 0
  activeDeadlineSeconds: 300
  ttlSecondsAfterFinished: 3600
  template:
    metadata:
      labels:
        app.kubernetes.io/name: taskoid
        app.kubernetes.io/component: first-account
        taskoid/db-client: "true"
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      enableServiceLinks: false
      imagePullSecrets:
        - name: taskoid-registry
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        runAsGroup: 1000
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: first-account
          image: "${image}"
          command:
            - node
            - server/adapters/db/first-account.js
          env:
            - name: FIRST_ACCOUNT_EMAIL
              value: "${email}"
            - name: FIRST_ACCOUNT_NAME
              value: "${name}"${host_variable}
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: taskoid-migrate-env
                  key: DATABASE_URL
          resources:
            requests: { cpu: 50m, memory: 128Mi, ephemeral-storage: 64Mi }
            limits: { cpu: 500m, memory: 384Mi, ephemeral-storage: 256Mi }
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          volumeMounts:
            - name: database-ca
              mountPath: /database-ca
              readOnly: true
      volumes:
        - name: database-ca
          configMap:
            name: taskoid-database-ca
            optional: true
EOF_JOB

outcome=''
attempt=0
while [ "$attempt" -lt 160 ]; do
  outcome="$(in_namespace get job "$job" --output 'jsonpath={.status.conditions[?(@.status=="True")].type}')" || outcome=''
  case " $outcome " in
    *' Complete '* | *' Failed '*) break ;;
  esac
  attempt=$((attempt + 1))
  sleep 2
done
case " $outcome " in
  *' Complete '* | *' Failed '*) ;;
  *)
    in_namespace logs "job/${job}" || true
    die "the Job ${namespace}/${job} did not finish in time or its state could not be read; it is left in place"
    ;;
esac
log="$(in_namespace logs "job/${job}")" || log=''
[ -z "$log" ] || printf '%s\n' "$log"
log_is_complete ||
  die "the Job ${namespace}/${job} ended (${outcome}) but its log could not be read, is empty or lacks the ids; it is left in place for an hour. Read the log, or delete the Job and run this again with ${retry_args}"
case " $outcome " in
  *' Failed '*) ;;
  *)
    if [ -n "$host" ]; then
      expected_host="$(printf '%s' "$host" | tr 'A-Z' 'a-z')"
      if ! printf '%s\n' "$log" | grep -qxF "host=${expected_host}"; then
        namespace_flag=''
        [ "$namespace" = taskoid ] || namespace_flag=" --namespace ${namespace}"
        die "the Job ${namespace}/${job} finished without printing host=${expected_host}, so attachment of ${host} is not confirmed; it is left in place for an hour. Inspect its log, check tenant_domains with ops/k8s/scripts/database-shell.sh --context ${context}${namespace_flag}, or delete the Job and run this again with ${retry_args} on an image that supports --host"
      fi
    fi
    ;;
esac
in_namespace delete job "$job" >/dev/null
case " $outcome " in
  *' Failed '*) die "the Job failed; its log is above. Unless the log says \"refused\", run this again with ${retry_args}: it never creates a second account" ;;
esac
