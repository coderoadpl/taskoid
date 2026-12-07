#!/usr/bin/env bash
set -euo pipefail

apple_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

swift run --quiet --package-path "$apple_dir/Tools" --force-resolved-versions -c release \
  xcodegen generate --spec "$apple_dir/project.yml" --project "$apple_dir" --quiet

# The generated project is gitignored, so -onlyUsePackageVersionsFromResolvedFile
# can only see the committed pins if they are copied into it.
kit_resolved="$apple_dir/TaskoidKit/Package.resolved"
project_resolved_dir="$apple_dir/Taskoid.xcodeproj/project.xcworkspace/xcshareddata/swiftpm"
if [[ -f "$kit_resolved" ]]; then
  mkdir -p "$project_resolved_dir"
  cp "$kit_resolved" "$project_resolved_dir/Package.resolved"
else
  rm -f "$project_resolved_dir/Package.resolved"
fi

echo "bootstrap: generated $apple_dir/Taskoid.xcodeproj"
