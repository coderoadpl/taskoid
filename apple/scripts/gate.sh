#!/usr/bin/env bash
set -euo pipefail

apple_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(cd "$apple_dir/.." && pwd)"
kit_dir="$apple_dir/TaskoidKit"

usage() {
  echo "usage: apple/scripts/gate.sh spm|mac|ios|all" >&2
  exit 2
}

swift_lint() {
  local failed=0
  local -a production=("$kit_dir/Sources" "$apple_dir/Apps")
  local -a banned=('@unchecked[[:space:]]+Sendable' 'nonisolated\(unsafe\)' 'try!' 'as!' 'fatalError\(')
  local pattern
  for pattern in "${banned[@]}"; do
    if grep -rnE --include='*.swift' "$pattern" "${production[@]}"; then
      echo "swift-lint: '$pattern' is banned outside tests (PRD §11.4)." >&2
      failed=1
    fi
  done
  if grep -rnE --include='*.swift' '^[[:space:]]*(@preconcurrency[[:space:]]+)?import[[:space:]]+JavaScriptCore' "$apple_dir"; then
    echo "swift-lint: JavaScriptCore is banned (PRD §11.4)." >&2
    failed=1
  fi
  if grep -rnE --include='*.swift' '(^|[^[:alnum:]_.])print\(|Swift\.print\(' "$kit_dir/Sources"; then
    echo "swift-lint: print( is banned in TaskoidKit/Sources; use os.Logger." >&2
    failed=1
  fi
  if [[ "$failed" -ne 0 ]]; then
    return 1
  fi
  echo "swift-lint: OK"
}

gate_spm() {
  (cd "$repo_root" && pnpm --silent run apple:license-check)
  swift_lint
  swift build --package-path "$kit_dir" --force-resolved-versions -Xswiftc -warnings-as-errors
  swift test --package-path "$kit_dir" --force-resolved-versions --parallel
}

xcodebuild_test() {
  local scheme="$1" destination="$2" derived="$3"
  xcodebuild \
    -project "$apple_dir/Taskoid.xcodeproj" \
    -scheme "$scheme" \
    -destination "$destination" \
    -xcconfig "$apple_dir/Config/Unsigned.xcconfig" \
    -skipPackagePluginValidation \
    -onlyUsePackageVersionsFromResolvedFile \
    -derivedDataPath "$apple_dir/build/$derived" \
    test
}

gate_mac() {
  "$apple_dir/scripts/bootstrap.sh"
  xcodebuild_test TaskoidMac 'platform=macOS,arch=arm64' dd
}

gate_ios() {
  "$apple_dir/scripts/bootstrap.sh"
  local udid
  udid="$("$apple_dir/scripts/pick-sim.sh")"
  xcodebuild_test TaskoidIOS "platform=iOS Simulator,id=$udid" dd-ios
}

[[ $# -eq 1 ]] || usage
case "$1" in
  spm) gate_spm ;;
  mac) gate_mac ;;
  ios) gate_ios ;;
  all) gate_spm && gate_mac && gate_ios ;;
  *) usage ;;
esac
