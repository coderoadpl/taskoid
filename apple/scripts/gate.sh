#!/usr/bin/env bash
set -euo pipefail

apple_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(cd "$apple_dir/.." && pwd)"
kit_dir="$apple_dir/TaskoidKit"

usage() {
  echo "usage: apple/scripts/gate.sh spm|mac|mac-ui|ios|all" >&2
  exit 2
}

import_prefix='(^|[^[:alnum:]_])import[[:space:]]+((typealias|struct|class|enum|protocol|let|var|func)[[:space:]]+)?'

allowed_kit_imports() {
  case "$1" in
    TaskoidSync) echo "TaskoidAPI TaskoidStore" ;;
    TaskoidFeatures) echo "TaskoidSync TaskoidStore TaskoidSystem" ;;
    TaskoidSystem) echo "TaskoidStore TaskoidSync" ;;
    TaskoidStoreProbe) echo "TaskoidStore" ;;
    *) echo "" ;;
  esac
}

kit_import_lint() {
  local failed=0 target_dir target module allowed hit
  for target_dir in "$kit_dir"/Sources/*/; do
    target="$(basename "$target_dir")"
    allowed=" $(allowed_kit_imports "$target") "
    while IFS= read -r hit; do
      for module in $(printf '%s\n' "${hit#*:*:}" | grep -oE "${import_prefix}Taskoid[[:alnum:]_]*" \
        | grep -oE 'Taskoid[[:alnum:]_]*$'); do
        if [[ "$allowed" != *" $module "* ]]; then
          echo "swift-lint: $target may not import $module (allowed:${allowed% }): $hit" >&2
          failed=1
        fi
      done
    done < <(grep -rnE --include='*.swift' "${import_prefix}Taskoid[[:alnum:]_]*" "$target_dir" || true)
  done
  return "$failed"
}

swift_lint() {
  local failed=0
  local -a production=("$kit_dir/Sources" "$apple_dir/Apps")
  local -a banned=('@unchecked[[:space:]]+Sendable' 'nonisolated\(unsafe\)' 'try!' 'as!' 'fatalError\(' '@_exported([^[:alnum:]_]|$)')
  local pattern
  for pattern in "${banned[@]}"; do
    if grep -rnE --include='*.swift' "$pattern" "${production[@]}"; then
      echo "swift-lint: '$pattern' is banned outside tests (PRD §11.4)." >&2
      failed=1
    fi
  done
  local -a source_roots=()
  local entry
  for entry in "$apple_dir"/* "$apple_dir"/.[!.]*; do
    [[ -e "$entry" && "$entry" != "$apple_dir/build" ]] && source_roots+=("$entry")
  done
  if grep -rnE --include='*.swift' --exclude-dir=.build --exclude-dir=.swiftpm \
    "${import_prefix}JavaScriptCore([^[:alnum:]_]|\$)" "${source_roots[@]}"; then
    echo "swift-lint: JavaScriptCore is banned (PRD §11.4)." >&2
    failed=1
  fi
  if grep -rnE --include='*.swift' '(^|[^[:alnum:]_.])print\(|Swift\.print\(' "$kit_dir/Sources"; then
    echo "swift-lint: print( is banned in TaskoidKit/Sources; use os.Logger." >&2
    failed=1
  fi
  kit_import_lint || failed=1
  if [[ "$failed" -ne 0 ]]; then
    return 1
  fi
  echo "swift-lint: OK"
}

gate_spm() {
  (cd "$repo_root" && pnpm --silent run apple:license-check)
  swift_lint
  swift build --package-path "$kit_dir" --force-resolved-versions --explicit-target-dependency-import-check error \
    -Xswiftc -warnings-as-errors
  swift test --package-path "$kit_dir" --force-resolved-versions --parallel
}

xcodebuild_test() {
  local scheme="$1" destination="$2" derived="$3"
  shift 3
  xcodebuild \
    -project "$apple_dir/Taskoid.xcodeproj" \
    -scheme "$scheme" \
    -destination "$destination" \
    -xcconfig "$apple_dir/Config/Unsigned.xcconfig" \
    -skipPackagePluginValidation \
    -onlyUsePackageVersionsFromResolvedFile \
    -derivedDataPath "$apple_dir/build/$derived" \
    "$@" \
    LM_SKIP_METADATA_EXTRACTION=YES SWIFT_EMIT_LOC_STRINGS=YES \
    test
}

localization_check() {
  (cd "$repo_root" && pnpm --silent run apple:localization-check "$apple_dir/build/$1")
}

gate_mac() {
  "$apple_dir/scripts/bootstrap.sh"
  xcodebuild_test TaskoidMac 'platform=macOS,arch=arm64' dd
  localization_check dd
}

gate_mac_ui() {
  "$apple_dir/scripts/bootstrap.sh"
  xcodebuild_test TaskoidMacUI 'platform=macOS,arch=arm64' dd-ui
}

gate_ios() {
  "$apple_dir/scripts/bootstrap.sh"
  local udid
  udid="$("$apple_dir/scripts/pick-sim.sh")"
  xcodebuild_test TaskoidIOS "platform=iOS Simulator,id=$udid" dd-ios
  localization_check dd-ios
}

[[ $# -eq 1 ]] || usage
case "$1" in
  spm) gate_spm ;;
  mac) gate_mac ;;
  mac-ui) gate_mac_ui ;;
  ios) gate_ios ;;
  all) gate_spm; gate_mac; gate_ios ;;
  *) usage ;;
esac
