#!/usr/bin/env bash
set -euo pipefail

min_ios="${TASKOID_SIM_MIN_IOS:-26.0}"

if [[ -n "${TASKOID_SIM_UDID:-}" ]]; then
  echo "$TASKOID_SIM_UDID"
  exit 0
fi

udid="$(
  xcrun simctl list devices available --json | jq -r --arg min "$min_ios" '
    def ver: (split(".") | map(tonumber)) as $p | [$p[0] // 0, $p[1] // 0, $p[2] // 0];
    [ .devices | to_entries[]
      | select(.key | test("SimRuntime\\.iOS-"))
      | (.key | capture("iOS-(?<v>[0-9-]+)$").v | gsub("-"; ".")) as $runtime
      | select(($runtime | ver) >= ($min | ver))
      | .value[]
      | select(.name | startswith("iPhone"))
      | { udid, booted: (.state == "Booted"), runtime: ($runtime | ver), name } ]
    | sort_by([(if .booted then 1 else 0 end), .runtime, .name])
    | last
    | .udid // empty
  '
)"

if [[ -z "$udid" ]]; then
  echo "pick-sim: no available iPhone simulator with iOS >= $min_ios." >&2
  echo "pick-sim: install one with: xcodebuild -downloadPlatform iOS" >&2
  exit 1
fi

echo "$udid"
