#!/bin/sh
set -eu

restore_dir="${DRILL_RESTORE_DIR:-/restore}"
backup_prefix="${BACKUP_PREFIX:-taskoid}"
prefix="${S3_PREFIX:-}"
prefix="${prefix%/}"
remote="offsite:${S3_BUCKET}${prefix:+/${prefix}}"

newest="$(rclone lsf "$remote" --files-only --include "/${backup_prefix}-*.dump.gpg" | sort | tail -n 1)"
if [ -z "$newest" ]; then
  printf 'drill: the off-site prefix holds no %s-*.dump.gpg object\n' "$backup_prefix" >&2
  exit 1
fi

for suffix in '' .sha256; do
  rclone copyto "${remote}/${newest}${suffix}" "${restore_dir}/${newest}${suffix}" --transfers 1
done
expectation="${newest}.counts"
metadata="$(rclone lsf "$remote" --files-only --include "/${expectation}")"
if [ "$metadata" = "$expectation" ]; then
  rclone copyto "${remote}/${expectation}" "${restore_dir}/${expectation}" --transfers 1
elif [ -n "$metadata" ]; then
  printf 'drill: unexpected row-count metadata listing\n' >&2
  exit 1
fi
printf '%s\n' "$newest" >"${restore_dir}/artifact"
printf 'drill: fetched %s\n' "$newest"
