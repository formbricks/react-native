#!/usr/bin/env bash
# The bundled SDK Core: the copy that ships inside the SDK and runs whenever no downloaded copy can
# (spec section 5). It lives in packages/react-native/assets/sdk-core as mobile.umd.cjs, next to the
# {version, sha256, commit} it was published with in mobile-build.json. `commit` is the
# formbricks/formbricks commit whose packages/sdk-core/mobile-build.json records the same version and
# sha256, so a reviewer can trace the file to its source.
#
#   scripts/sdk-core/update-bundled-sdk-core.sh --commit <40-hex commit> [manifest-url]
#     Reads a server's manifest (Formbricks Cloud's by default), downloads the copy it names for this
#     shell's protocol, checks its SHA-256, checks that the commit records the same copy, and writes
#     the file and its {version, sha256, commit}. Nothing is written unless every check passes.
#     Commit both files together.
#
#   scripts/sdk-core/update-bundled-sdk-core.sh --check
#     Fails unless the committed file matches its recorded sha256 and the recorded commit records the
#     same copy. CI's unit-tests job runs it.
#
# Env: BUNDLED_DIR (default: the SDK's assets/sdk-core folder), PROTOCOL (default 1, this shell's protocol),
#      CURL (default curl; tests swap in a fake server).
# Tests: scripts/sdk-core/test/update-bundled-sdk-core.test.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
bundled_dir="${BUNDLED_DIR:-$here/../../packages/react-native/assets/sdk-core}"
protocol="${PROTOCOL:-1}"
curl_cmd="${CURL:-curl}"
cloud_manifest="https://app.formbricks.com/js/sdk/mobile.json"
source_repo="https://raw.githubusercontent.com/formbricks/formbricks"

die() {
  echo "error: $*" >&2
  exit 1
}

sha256_of() {
  shasum -a 256 "$1" | cut -d' ' -f1
}

# scheme://host[:port] of a URL, lower-cased, without a default port.
origin_of() {
  sed -E 's#^([a-zA-Z][a-zA-Z0-9+.-]*://[^/?#]+).*#\1#' <<<"$1" | tr '[:upper:]' '[:lower:]' \
    | sed -E 's#^(https://[^/]*):443$#\1#; s#^(http://[^/]*):80$#\1#'
}

# $2 resolved against the manifest URL $1, as the SDK's Loader resolves it.
resolve() {
  local base="${1%%[?#]*}" ref="$2"
  case "$ref" in
    *://*) echo "$ref" ;;
    //*) echo "${base%%://*}:$ref" ;;
    /*) echo "$(origin_of "$base")$ref" ;;
    \?*) echo "$base$ref" ;;
    *) echo "${base%/*}/$ref" ;;
  esac
}

# Downloads $1 to $2. Like the SDK's Loader, it refuses an answer that a redirect fetched from
# another origin.
fetch() {
  local effective
  effective="$("$curl_cmd" --fail --silent --show-error --location --proto '=https' --max-time 60 \
    --write-out '%{url_effective}' --output "$2" "$1")" || return 1
  if [[ "$(origin_of "$effective")" != "$(origin_of "$1")" ]]; then
    echo "error: $1 was redirected to another origin: $effective" >&2
    return 1
  fi
}

new_work_dir() {
  work="$(mktemp -d)"
  # shellcheck disable=SC2064 # expand now: the trap runs after the calling function returns.
  trap "rm -rf -- '$work'" EXIT
}

valid_commit() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]] || die "the commit must be 40 lower-case hex characters: ${1:-none}"
}

# Fails unless formbricks/formbricks at commit $1 records SDK Core version $2 with sha256 $3.
check_commit() {
  local commit="$1" version="$2" sha256="$3" source_version source_sha256
  valid_commit "$commit"
  fetch "$source_repo/$commit/packages/sdk-core/mobile-build.json" "$work/source.json" \
    || die "could not read packages/sdk-core/mobile-build.json at commit $commit"
  source_version="$(jq -er '.version' "$work/source.json")" || die "commit $commit records no version"
  source_sha256="$(jq -er '.sha256' "$work/source.json" | tr '[:upper:]' '[:lower:]')" \
    || die "commit $commit records no sha256"
  [[ "$source_version" == "$version" && "$source_sha256" == "$sha256" ]] \
    || die "commit $commit records SDK Core $source_version ($source_sha256), not $version ($sha256)"
}

check() {
  local recorded actual version commit work
  recorded="$(jq -er '.sha256' "$bundled_dir/mobile-build.json")"
  version="$(jq -er '.version' "$bundled_dir/mobile-build.json")"
  commit="$(jq -r '.commit // ""' "$bundled_dir/mobile-build.json")"
  actual="$(sha256_of "$bundled_dir/mobile.umd.cjs")"
  if [[ "$recorded" != "$actual" ]]; then
    die "the bundled SDK Core does not match mobile-build.json: recorded $recorded, file is $actual." \
      "Run scripts/sdk-core/update-bundled-sdk-core.sh and commit both files."
  fi
  new_work_dir
  check_commit "$commit" "$version" "$recorded"
  echo "The bundled SDK Core $version matches its recorded sha256 and commit $commit."
}

update() {
  local manifest_url="$1" commit="$2" work copy version sha256 url file_url actual
  [[ -n "$commit" ]] || die "--commit <40-hex formbricks/formbricks commit> is required"
  valid_commit "$commit"
  [[ "$manifest_url" == https://* ]] || die "the manifest URL must be https: $manifest_url"
  new_work_dir

  fetch "$manifest_url" "$work/manifest.json" || die "could not read the manifest at $manifest_url"
  copy="$(jq -ec --argjson protocol "$protocol" \
    '[.copies[]? | select(.protocol == $protocol)][0] // empty' "$work/manifest.json")" \
    || die "the manifest names no copy for protocol $protocol"
  version="$(jq -er '.version' <<<"$copy")"
  sha256="$(jq -er '.sha256' <<<"$copy" | tr '[:upper:]' '[:lower:]')"
  url="$(jq -er '.url' <<<"$copy")"
  [[ "$sha256" =~ ^[0-9a-f]{64}$ ]] || die "the manifest's sha256 is not a SHA-256: $sha256"

  file_url="$(resolve "$manifest_url" "$url")"
  [[ "$(origin_of "$file_url")" == "$(origin_of "$manifest_url")" ]] \
    || die "refused $file_url: the file must be on the manifest's origin"

  fetch "$file_url" "$work/mobile.umd.cjs" || die "could not download $file_url"
  actual="$(sha256_of "$work/mobile.umd.cjs")"
  [[ "$actual" == "$sha256" ]] \
    || die "SDK Core $version failed the hash check: the manifest says $sha256, the download is $actual"
  check_commit "$commit" "$version" "$sha256"

  jq -n --arg version "$version" --arg sha256 "$sha256" --arg commit "$commit" \
    '{version: $version, sha256: $sha256, commit: $commit}' >"$work/mobile-build.json"
  mkdir -p "$bundled_dir"
  cp "$work/mobile.umd.cjs" "$work/mobile-build.json" "$bundled_dir/"
  echo "Bundled SDK Core $version ($sha256) from $file_url"
}

mode=update
commit=""
manifest_url="$cloud_manifest"
while (($#)); do
  case "$1" in
    --check) mode=check ;;
    --commit)
      [[ $# -ge 2 ]] || die "--commit needs a value"
      commit="$2"
      shift
      ;;
    -h | --help) mode=help ;;
    *) manifest_url="$1" ;;
  esac
  shift
done

case "$mode" in
  check) check ;;
  help) sed -n '2,20p' "$0" ;;
  *) update "$manifest_url" "$commit" ;;
esac
