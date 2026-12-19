#!/bin/sh
set -eu

port="${PORT:-46317}"
attempts="${DRILL_READY_ATTEMPTS:-60}"

BETTER_AUTH_SECRET="$(head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n')"
export BETTER_AUTH_SECRET

node server/app/entry.node.js &
app_pid="$!"
trap 'kill "$app_pid" 2>/dev/null || true' 0

attempt=0
while [ "$attempt" -lt "$attempts" ]; do
  if node -e "fetch('http://127.0.0.1:${port}/api/health/ready').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"; then
    printf 'drill: the release booted on the restored database and reported ready\n'
    exit 0
  fi
  kill -0 "$app_pid" 2>/dev/null || break
  attempt=$((attempt + 1))
  sleep 2
done
printf 'drill: the release did not report ready on the restored database\n' >&2
exit 1
