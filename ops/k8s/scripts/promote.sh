#!/bin/sh
set -eu
umask 077

usage() {
  cat >&2 <<'USAGE'
Usage: promote.sh --digest sha256:<64 hex> --sha <40 hex commit> --params <file>
                  --auth-stage baseline|cutover|own-accounts [--stopped]
                  [--with-tailnet | --without-tailnet] [--no-push]

Run it inside a clone of the production repository, on main and level with
origin. It renders the prod-1 overlay of this checkout into
clusters/prod-1/taskoid/{data,migrate,app}, makes one signed commit and
pushes it. The only local commit it accepts is the same promotion, signed and
left by a failed push; it pushes that one. The parameter file holds non-secret values
only (see overlays/prod-1/params.example.env). --auth-stage picks the
app and migrate overlays: baseline renders overlays/prod-1/app (public web
stopped) and overlays/prod-1/migrate (migrations only); cutover renders
overlays/prod-1/app-cutover (Together sign-in, OAuth server on) and
overlays/prod-1/migrate-cutover (migrations, then db:link-owner), and refuses a
placeholder OWNER_SUBJECT; own-accounts renders overlays/prod-1/app-own-accounts
(Taskoid's own accounts, registration closed, OAuth server on) and
overlays/prod-1/migrate-own-accounts, needs no TOGETHER_*, OWNER_* or tailnet
parameter and refuses --with-tailnet. --stopped, for own-accounts only, renders
the same stage with the public web at zero replicas.
USAGE
  exit 2
}

die() {
  printf 'promote: %s\n' "$*" >&2
  exit 1
}

hash_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -d ' ' -f 1
  else
    shasum -a 256 | cut -d ' ' -f 1
  fi
}

digest=''
release_sha=''
params=''
auth_stage=''
with_tailnet=''
without_tailnet=''
stopped=''
push=1
while [ $# -gt 0 ]; do
  case "$1" in
    --digest) [ $# -ge 2 ] || usage; digest="$2"; shift 2 ;;
    --sha) [ $# -ge 2 ] || usage; release_sha="$2"; shift 2 ;;
    --params) [ $# -ge 2 ] || usage; params="$2"; shift 2 ;;
    --auth-stage) [ $# -ge 2 ] || usage; auth_stage="$2"; shift 2 ;;
    --with-tailnet) with_tailnet=1; shift ;;
    --without-tailnet) without_tailnet=1; shift ;;
    --stopped) stopped=1; shift ;;
    --no-push) push=''; shift ;;
    *) usage ;;
  esac
done
[ -n "$digest" ] && [ -n "$release_sha" ] && [ -n "$params" ] && [ -n "$auth_stage" ] || usage
case "$auth_stage" in
  baseline) app_overlay=app; migrate_overlay=migrate ;;
  cutover) app_overlay=app-cutover; migrate_overlay=migrate-cutover ;;
  own-accounts) app_overlay=app-own-accounts; migrate_overlay=migrate-own-accounts ;;
  *) die '--auth-stage must be baseline, cutover or own-accounts' ;;
esac
if [ "$auth_stage" = own-accounts ]; then
  [ -z "$with_tailnet" ] || die '--auth-stage own-accounts has no tailnet listener; drop --with-tailnet'
  [ -z "$stopped" ] || app_overlay=app-own-accounts-stopped
elif [ -n "$stopped" ]; then
  die '--stopped is for --auth-stage own-accounts only; the other stages stop with --auth-stage baseline'
fi

[ -z "$with_tailnet" ] || [ -z "$without_tailnet" ] || die 'choose only one tailnet flag'

app_digest="${digest#sha256:}"
[ "$app_digest" != "$digest" ] || die '--digest must look like sha256:<64 hex>'
case "$app_digest" in
  *[!0-9a-f]* | '') die '--digest must look like sha256:<64 hex>' ;;
esac
[ "${#app_digest}" -eq 64 ] || die '--digest must look like sha256:<64 hex>'
case "$release_sha" in
  *[!0-9a-f]* | '') die '--sha must be a full 40-character commit id' ;;
esac
[ "${#release_sha}" -eq 40 ] || die '--sha must be a full 40-character commit id'
case "$params" in -*) params="./${params}" ;; esac
[ -f "$params" ] && [ -r "$params" ] || die "cannot read the parameter file ${params}; it must be a regular file"

rendered_raw='' staging='' pending_copy='' params_copy=''
trap 'trap "" HUP INT TERM; rm -rf -- "$rendered_raw" "$staging" "$pending_copy" "$params_copy"' EXIT
trap 'trap "" HUP INT TERM; rm -rf -- "$rendered_raw" "$staging" "$pending_copy" "$params_copy"; exit 1' HUP INT TERM
rendered_raw="$(trap '' HUP INT TERM; mktemp "${TMPDIR:-/tmp}/taskoid-promote.XXXXXX")"
staging="$(trap '' HUP INT TERM; mktemp -d "${TMPDIR:-/tmp}/taskoid-promote.XXXXXX")"
pending_copy="$(trap '' HUP INT TERM; mktemp -d "${TMPDIR:-/tmp}/taskoid-promote.XXXXXX")"
params_copy="$(trap '' HUP INT TERM; mktemp "${TMPDIR:-/tmp}/taskoid-promote.XXXXXX")"
cat <"$params" >"$params_copy" || die "cannot read the parameter file ${params}"
params="$params_copy"
params_text="$(env LC_ALL=C tr -d '\000' <"$params" && printf 'x')" &&
  printf '%s' "${params_text%x}" | cmp -s - "$params" ||
  die 'the parameter file contains a NUL byte or cannot be checked'

placeholder_subject() {
  printf '%s\n' "$1" | tr 'A-Z' 'a-z' | tr -cs 'a-z0-9\n' '\n' |
    grep -qxE 'example|placeholder|pending|todo|tbd|changeme|unknown|dummy|fake|sample|unset|none|null|enrolment|enrollment'
}

owner_subject=''
app_role=''
backup_role=''
seen_keys=' '
line_number=0
while IFS= read -r line || [ -n "$line" ]; do
  line_number=$((line_number + 1))
  [ -n "$line" ] || continue
  key="${line%%=*}"
  value="${line#*=}"
  [ "$key" != "$line" ] || die "line ${line_number} of the parameter file is not KEY=value"
  case "$key" in
    '' | *[!A-Z0-9_]*) die "line ${line_number} of the parameter file has an invalid key" ;;
    APP_DIGEST | RELEASE_SHA | CONFIG_REVISION) die "${key} is set by promote.sh, remove it from the parameter file" ;;
  esac
  case "$seen_keys" in
    *" ${key} "*) die "${key} is set more than once in the parameter file (again on line ${line_number}); keep exactly one value" ;;
  esac
  seen_keys="${seen_keys}${key} "
  case "$value" in
    '' | *[!A-Za-z0-9._:/@=,+-]*) die "the value of ${key} is empty or holds a character outside A-Za-z0-9._:/@=,+-" ;;
  esac
  case "$key" in
    KUBE_API_ADDRESS | DATABASE_ADDRESS)
      example=192.0.2.10
      [ "$key" = KUBE_API_ADDRESS ] || example=192.0.2.20
      [ "$value" != "$example" ] || die "${key} still holds the params.example.env value; set it first (ops/k8s/README.md §6)"
      ipv4_octet='(0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])'
      if [ "$value" = 0.0.0.0 ] || ! printf '%s\n' "$value" | grep -qxE "${ipv4_octet}(\.${ipv4_octet}){3}"; then
        die "${key} must be one canonical IPv4 address other than 0.0.0.0, without a port or CIDR suffix (ops/k8s/README.md §6)"
      fi
      ;;
    DATABASE_PORT)
      case "$value" in 0* | *[!0-9]* | ??????*) die 'DATABASE_PORT must be a port number from 1 to 65535' ;; esac
      [ "$value" -le 65535 ] || die 'DATABASE_PORT must be a port number from 1 to 65535'
      ;;
    DATABASE_HOST)
      case "$value" in [!a-z]* | *[!a-z0-9-]* | *-) die 'DATABASE_HOST must be one lowercase DNS label (ops/k8s/README.md §6)' ;; esac
      ;;
    DATABASE_CA_BASE64)
      command -v openssl >/dev/null 2>&1 || die 'openssl is missing'
      printf '%s\n' "$value" | openssl base64 -d -A >"$rendered_raw" 2>/dev/null ||
        die 'DATABASE_CA_BASE64 must be a PEM certificate bundle in base64 on one line (ops/k8s/README.md §6)'
      [ -s "$rendered_raw" ] ||
        die 'DATABASE_CA_BASE64 must be a PEM certificate bundle in base64 on one line (ops/k8s/README.md §6)'
      cert_count=0
      in_cert=0
      cert_pem=''
      bom="$(printf '\357\273\277')"
      cr="$(printf '\r')"
      ws="$(printf ' \t')"
      while IFS= read -r pem_line || [ -n "$pem_line" ]; do
        clean_line="${pem_line%"$cr"}"
        clean_line="${clean_line#"$bom"}"
        clean_line="${clean_line%"${clean_line##*[!$ws]}"}"
        if [ "$in_cert" -eq 0 ]; then
          case "$clean_line" in
            '-----BEGIN CERTIFICATE-----')
              in_cert=1
              cert_pem="${clean_line}
"
              ;;
            '-----BEGIN'*)
              die 'DATABASE_CA_BASE64 must be a PEM certificate bundle with CERTIFICATE blocks only in base64 on one line (ops/k8s/README.md §6)'
              ;;
          esac
        else
          cert_pem="${cert_pem}${clean_line}
"
          if [ "$clean_line" = '-----END CERTIFICATE-----' ]; then
            in_cert=0
            cert_count=$((cert_count + 1))
            printf '%s' "$cert_pem" | openssl x509 -inform PEM -noout 2>/dev/null ||
              die 'DATABASE_CA_BASE64 must be a PEM certificate bundle in base64 on one line (ops/k8s/README.md §6)'
            printf '%s' "$cert_pem" | openssl x509 -inform PEM -noout -checkend 0 >/dev/null 2>&1 ||
              die 'DATABASE_CA_BASE64 must be a non-expired CA PEM certificate bundle in base64 on one line (ops/k8s/README.md §6)'
            purposes="$(printf '%s' "$cert_pem" | openssl x509 -inform PEM -noout -purpose 2>/dev/null)" ||
              die 'DATABASE_CA_BASE64 must be a CA PEM certificate bundle in base64 on one line (ops/k8s/README.md §6)'
            printf '%s\n' "$purposes" | grep -qx 'SSL server CA : Yes' ||
              die 'DATABASE_CA_BASE64 must be a CA PEM certificate bundle in base64 on one line (ops/k8s/README.md §6)'
            cert_pem=''
          fi
        fi
      done <"$rendered_raw"
      : >"$rendered_raw"
      [ "$in_cert" -eq 0 ] && [ "$cert_count" -ge 1 ] ||
        die 'DATABASE_CA_BASE64 must be a PEM certificate bundle in base64 on one line (ops/k8s/README.md §6)'
      ;;
  esac
  [ "$key" != OWNER_SUBJECT ] || owner_subject="$value"
  [ "$key" != DATABASE_APP_ROLE ] || app_role="$value"
  [ "$key" != DATABASE_BACKUP_ROLE ] || backup_role="$value"
done <"$params"
[ -z "$app_role" ] || [ "$app_role" != "$backup_role" ] || die 'DATABASE_BACKUP_ROLE must differ from DATABASE_APP_ROLE: the backup role would receive write access'
if [ "$auth_stage" = cutover ]; then
  [ -n "$owner_subject" ] || die '--auth-stage cutover runs db:link-owner and needs OWNER_SUBJECT in the parameter file'
  if placeholder_subject "$owner_subject"; then
    die 'OWNER_SUBJECT looks like a placeholder; db:link-owner would pin it for good. Read the real subject first (ops/k8s/README.md §12 step 11)'
  fi
fi

command -v kubectl >/dev/null 2>&1 || die 'kubectl is missing'
command -v git >/dev/null 2>&1 || die 'git is missing'
command -v gh >/dev/null 2>&1 || die 'gh is missing (required to verify image provenance)'
command -v node >/dev/null 2>&1 || die 'Node 24 is missing (required for YAML rendering)'

script_dir="$(cd "$(dirname -- "$0")" && pwd)"
source_root="$(git -C "$script_dir" rev-parse --show-toplevel)"
target_root="$(git rev-parse --show-toplevel 2>/dev/null)" || die 'run promote.sh inside a clone of the production repository'
[ "$target_root" != "$source_root" ] || die 'run promote.sh inside a clone of the production repository, not inside the Taskoid checkout'
[ -z "$(git -C "$source_root" status --porcelain -- ops/k8s ops/backup)" ] || die 'the Taskoid checkout has uncommitted changes under ops/k8s or ops/backup'
[ -z "$(git -C "$target_root" status --porcelain -- clusters/prod-1/taskoid)" ] || die 'production manifests have uncommitted changes; use a clean production clone before promoting'
source_commit="$(git -C "$source_root" rev-parse HEAD)"
[ "$source_commit" = "$release_sha" ] || die 'source HEAD must equal --sha; check out the requested release before promoting'
[ -z "$(git -C "$source_root" status --porcelain -- scripts/promote-render.ts)" ] || die 'the YAML renderer has uncommitted changes'
# The owner runs this check against the registry. Tests replace gh on PATH.
gh attestation verify "oci://ghcr.io/coderoadpl/taskoid@${digest}" \
  --repo coderoadpl/taskoid \
  --signer-workflow coderoadpl/taskoid/.github/workflows/release-image.yml \
  --source-digest "$release_sha" >/dev/null || die 'image attestation does not verify for --digest and --sha; nothing was promoted'
if [ -z "$with_tailnet" ] && [ -z "$without_tailnet" ] && [ -f "${target_root}/clusters/prod-1/taskoid/app/tailnet.yaml" ]; then
  if [ "$auth_stage" = own-accounts ]; then
    die 'an existing tailnet listener would be pruned; --auth-stage own-accounts has no tailnet listener, so pass --without-tailnet to remove it'
  fi
  die 'an existing tailnet listener would be pruned; choose --with-tailnet or explicitly --without-tailnet'
fi

fresh_clone='use a fresh clone of main of the production repository and run the same command there'
[ "$(git -C "$target_root" symbolic-ref --quiet --short HEAD)" = main ] || die "the production clone is not on main; ${fresh_clone}"
head="$(git -C "$target_root" rev-parse --verify --quiet HEAD)" || head=''
pending=''
if [ -n "$push" ]; then
  remote_main="$(git -C "$target_root" ls-remote origin refs/heads/main)" || die 'cannot read main of the production repository; nothing was changed, run the same command again'
  remote_main="${remote_main%%[!0-9a-f]*}"
  if [ "$head" != "$remote_main" ]; then
    pending=1
    [ -n "$head" ] &&
      [ "$(git -C "$target_root" rev-list --parents --max-count 1 "$head")" = "${head}${remote_main:+ ${remote_main}}" ] &&
      [ "$(git -C "$target_root" diff-tree --root --no-commit-id --name-only -r "$head" | cut -d / -f 1-3 | sort -u)" = clusters/prod-1/taskoid ] ||
      die "main of the production clone is neither level with origin nor exactly one pending promotion ahead of it; ${fresh_clone}"
  fi
fi

push_head() {
  git -C "$target_root" push --quiet origin "${head}:refs/heads/main" ||
    die "the push of ${head} is not confirmed; the remote may have accepted it. Read main of the production repository and the live state before you assume that the app is stopped. After a network error run the same command again; if the push was rejected, ${fresh_clone}"
  printf 'promote: pushed %s, Flux picks the commit up after it verifies the signature\n' "$head"
}

render() {
  kubectl kustomize --load-restrictor LoadRestrictionsNone "${source_root}/ops/k8s/overlays/prod-1/$1" >"$rendered_raw" ||
    die "cannot render overlays/prod-1/$1"
  [ -s "$rendered_raw" ] || die "overlays/prod-1/$1 rendered nothing"
  node "${source_root}/scripts/promote-render.ts" "$rendered_raw" "$params" "$app_digest" "$release_sha" >"${staging}/$2" ||
    die "cannot validate or substitute YAML for overlays/prod-1/$1; install the frozen Taskoid dependencies with Node 24 first"
}

parts='data migrate app'
for part in $parts; do
  mkdir -p "${staging}/${part}"
  overlay="$part"
  [ "$part" != app ] || overlay="$app_overlay"
  [ "$part" != migrate ] || overlay="$migrate_overlay"
  render "$overlay" "${part}/manifests.yaml"
done
if [ -n "$with_tailnet" ]; then
  render tailnet app/tailnet.yaml
fi

config_revision="$(find "$staging" -type f | env LC_ALL=C sort | xargs cat | hash_of | cut -c 1-16)"
find "$staging" -type f | while IFS= read -r rendered; do
  node "${source_root}/scripts/promote-render.ts" "$rendered" "$params" "$app_digest" "$release_sha" "$config_revision" >"${rendered}.next" ||
    die 'cannot validate YAML with the final configuration revision'
  mv -- "${rendered}.next" "$rendered"
done

if leftover="$(grep -rhoE '<[A-Z0-9_]+>' "$staging" | env LC_ALL=C sort -u | tr '\n' ' ')" && [ -n "$leftover" ]; then
  die "the parameter file leaves these placeholders unset: ${leftover}"
fi
if grep -rqE '^kind: Secret$' "$staging"; then
  die 'the rendered output holds a Secret object'
fi

if [ -n "$pending" ]; then
  git -C "$target_root" archive "$head" clusters/prod-1/taskoid | tar -xf - -C "$pending_copy" &&
    diff -r "$staging" "${pending_copy}/clusters/prod-1/taskoid" >/dev/null ||
    die "the local commit ${head} is not this promotion; ${fresh_clone}"
  git -C "$target_root" verify-commit "$head" ||
    die "the signature of the local commit ${head} cannot be verified here; ${fresh_clone}"
  printf 'promote: commit %s already holds this promotion and is not pushed yet\n' "$head"
  push_head
  exit 0
fi

destination="${target_root}/clusters/prod-1/taskoid"
for part in $parts; do
  rm -rf -- "${destination:?}/${part}"
  mkdir -p "${destination}/${part}"
  cp -- "${staging}/${part}"/*.yaml "${destination}/${part}/"
done
chmod -R u=rwX,go=rX "$destination"

git -C "$target_root" add --all -- clusters/prod-1/taskoid
if git -C "$target_root" diff --cached --quiet -- clusters/prod-1/taskoid; then
  printf 'promote: commit %s already holds %s, nothing to commit or push\n' "$head" "$digest"
  exit 0
fi
git -C "$target_root" commit --quiet --gpg-sign \
  --message "Promote taskoid ${release_sha}" \
  --message "Image digest: ${digest}
Config revision: ${config_revision}
Auth stage: ${auth_stage}${stopped:+ (stopped)}
Manifests from: ${source_commit}" -- clusters/prod-1/taskoid
head="$(git -C "$target_root" rev-parse HEAD)"
printf 'promote: committed %s (config revision %s, auth stage %s)\n' "$head" "$config_revision" "$auth_stage"
if [ -n "$push" ]; then
  push_head
else
  printf 'promote: not pushed (--no-push)\n'
fi
