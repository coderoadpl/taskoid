#!/usr/bin/env bash
set -euo pipefail

usage() {
  fail 'usage: apple/scripts/archive.sh mac-local|ios-archive|ios-upload | --dry-run mac-local|ios-archive|ios-upload|all'
}

fail() {
  printf '%s\n' "$1" >&2
  exit 2
}

dry_run=0
if [[ "${1:-}" == --dry-run ]]; then
  dry_run=1
  shift
fi
[[ $# -eq 1 ]] || usage
case "$1" in
  mac-local|ios-archive|ios-upload) ;;
  all) [[ "$dry_run" == 1 ]] || usage ;;
  *) usage ;;
esac

if [[ "$1" == ios-upload && "$dry_run" == 0 && "${TASKOID_UPLOAD_OK:-}" != 1 ]]; then
  fail 'ios-upload is a store upload; set TASKOID_UPLOAD_OK=1 to proceed.'
fi

script_path="${BASH_SOURCE[0]}"
[[ "$script_path" == */* ]] || script_path="./$script_path"
apple_dir="$(cd "${script_path%/*}/.." && pwd)"
config_dir="$apple_dir/Config"
build_dir="$apple_dir/build"

read_team() {
  local local_config="$config_dir/Local.xcconfig"
  local missing_team='O1: set DEVELOPMENT_TEAM in apple/Config/Local.xcconfig.'
  local assignment='^[[:space:]]*DEVELOPMENT_TEAM[[:space:]]*=[[:space:]]*([A-Z0-9]{10})[[:space:]]*(//.*)?$'
  local ignored='^[[:space:]]*(//.*)?$'
  local line team=''
  [[ -f "$local_config" && -r "$local_config" ]] || fail "$missing_team"
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" =~ $ignored ]]; then
      continue
    fi
    [[ -z "$team" && "$line" =~ $assignment ]] || fail "$missing_team"
    team="${BASH_REMATCH[1]}"
  done < "$local_config"
  [[ -n "$team" ]] || fail "$missing_team"
  printf '%s\n' "$team"
}

build_number="${TASKOID_BUILD_NUMBER:-}"
if [[ -n "$build_number" && ! "$build_number" =~ ^[1-9][0-9]*(\.[0-9]+){0,2}$ ]]; then
  fail 'TASKOID_BUILD_NUMBER must be a build number such as 42 or 42.1.'
fi

team='YOUR_TEAM_ID'
if [[ "$dry_run" == 0 ]]; then
  team="$(read_team)"
fi

run() {
  if [[ "$dry_run" == 1 ]]; then
    printf '%q' "$1"
    shift
    if [[ $# -gt 0 ]]; then
      printf ' %q' "$@"
    fi
    printf '\n'
  else
    "$@"
  fi
}

archive() {
  local scheme="$1" destination="$2"
  local -a settings=("DEVELOPMENT_TEAM=$team")
  [[ -z "$build_number" ]] || settings+=("CURRENT_PROJECT_VERSION=$build_number")
  run mkdir -p "$build_dir"
  run "$apple_dir/scripts/bootstrap.sh"
  run xcodebuild -project "$apple_dir/Taskoid.xcodeproj" -scheme "$scheme" -configuration Release \
    -destination "$destination" -skipPackagePluginValidation -onlyUsePackageVersionsFromResolvedFile \
    -derivedDataPath "$build_dir/dd-$scheme" -allowProvisioningUpdates \
    "${settings[@]}" -archivePath "$build_dir/$scheme.xcarchive" archive
}

export_archive() {
  local scheme="$1" options="$2" export_dir="$3"
  run xcodebuild -exportArchive -archivePath "$build_dir/$scheme.xcarchive" \
    -exportOptionsPlist "$config_dir/$options" -exportPath "$export_dir" -allowProvisioningUpdates
}

install_mac() {
  local exported_app="$1" applications="$HOME/Applications"
  local installed_app="$applications/Taskoid.app" staging="$HOME/.taskoid-install-$$"
  local previous_app="$staging/Taskoid.previous.app" has_previous=0
  run mkdir -p "$applications"
  run mkdir "$staging"
  run ditto "$exported_app" "$staging/Taskoid.app"
  if [[ -e "$installed_app" || -L "$installed_app" ]]; then
    run mv "$installed_app" "$previous_app"
    has_previous=1
  fi
  if ! run mv "$staging/Taskoid.app" "$installed_app"; then
    if [[ "$has_previous" == 1 ]]; then
      mv "$previous_app" "$installed_app" || printf 'Previous app remains at %s\n' "$previous_app" >&2
    fi
    return 1
  fi
  if [[ "$has_previous" == 0 ]]; then
    run rmdir "$staging"
  elif [[ "$dry_run" == 0 ]]; then
    printf 'Previous app saved at %s\n' "$previous_app"
  fi
}

mac_local() {
  local export_dir="$build_dir/export-mac-$$"
  archive TaskoidMac 'platform=macOS,arch=arm64'
  run mkdir "$export_dir"
  export_archive TaskoidMac ExportOptions-MacDeveloper.plist "$export_dir"
  install_mac "$export_dir/Taskoid.app"
}

ios_archive() {
  archive TaskoidIOS 'generic/platform=iOS'
}

require_ios_archive_team() {
  local archive_dir="$build_dir/TaskoidIOS.xcarchive" archive_team
  [[ -d "$archive_dir" ]] || fail 'ios-upload: create the archive first with apple/scripts/archive.sh ios-archive.'
  if ! archive_team="$(plutil -extract ApplicationProperties.Team raw -expect string -o - "$archive_dir/Info.plist" 2>/dev/null)" || [[ "$archive_team" != "$team" ]]; then
    fail 'ios-upload: cannot confirm that the archive team matches DEVELOPMENT_TEAM; recreate it with apple/scripts/archive.sh ios-archive.'
  fi
}

ios_upload() {
  if [[ "$dry_run" == 0 ]]; then
    require_ios_archive_team
  fi
  export_archive TaskoidIOS ExportOptions-TestFlight.plist "$build_dir/export"
}

case "$1" in
  mac-local) mac_local ;;
  ios-archive) ios_archive ;;
  ios-upload) ios_upload ;;
  all) mac_local; ios_archive; ios_upload ;;
esac
