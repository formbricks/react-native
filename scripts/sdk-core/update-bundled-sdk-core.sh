#!/usr/bin/env bash
# The bundled SDK Core: the copy that ships inside the SDK and runs whenever no downloaded copy can
# (spec section 5). It lives in packages/react-native/assets/sdk-core as mobile.umd.cjs, next to the
# {version, sha256} it was published with in mobile-build.json.
#
#   scripts/sdk-core/update-bundled-sdk-core.sh [manifest-url]
#     Reads a server's manifest (Formbricks Cloud's by default), downloads the copy it names for this
#     shell's protocol, checks its SHA-256 and writes the file and its {version, sha256}. Nothing is
#     written unless the hash matches. Commit both files together.
#
#   scripts/sdk-core/update-bundled-sdk-core.sh --check
#     Fails unless the committed file matches its recorded sha256. CI's unit-tests job runs it.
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

check() {
  local recorded actual version
  recorded="$(jq -er '.sha256' "$bundled_dir/mobile-build.json")"
  version="$(jq -er '.version' "$bundled_dir/mobile-build.json")"
  actual="$(sha256_of "$bundled_dir/mobile.umd.cjs")"
  if [[ "$recorded" != "$actual" ]]; then
    die "the bundled SDK Core does not match mobile-build.json: recorded $recorded, file is $actual." \
      "Run scripts/sdk-core/update-bundled-sdk-core.sh and commit both files."
  fi
  echo "The bundled SDK Core $version matches its recorded sha256."
}

update() {
  local manifest_url="$1" work copy version sha256 url file_url actual
  [[ "$manifest_url" == https://* ]] || die "the manifest URL must be https: $manifest_url"
  work="$(mktemp -d)"
  # shellcheck disable=SC2064 # expand now: the trap runs after this function returns.
  trap "rm -rf -- '$work'" EXIT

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

  jq -n --arg version "$version" --arg sha256 "$sha256" '{version: $version, sha256: $sha256}' \
    >"$work/mobile-build.json"
  mkdir -p "$bundled_dir"
  cp "$work/mobile.umd.cjs" "$work/mobile-build.json" "$bundled_dir/"
  echo "Bundled SDK Core $version ($sha256) from $file_url"
}

case "${1:-}" in
  --check) check ;;
  -h | --help) sed -n '2,17p' "$0" ;;
  *) update "${1:-$cloud_manifest}" ;;
esac
