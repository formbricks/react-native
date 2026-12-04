#!/usr/bin/env bash
# Tests for scripts/sdk-core/update-bundled-sdk-core.sh. `curl` is replaced by a fake server that answers
# from files, so no network is needed. The first case checks the real committed bundled copy.
# Run: scripts/sdk-core/test/update-bundled-sdk-core.test.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/../update-bundled-sdk-core.sh"
failures=0
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

check() {
  local name="$1" expected="$2" actual="$3"
  if [[ "$expected" == "$actual" ]]; then
    echo "ok - $name"
  else
    echo "not ok - $name: expected '$expected', got '$actual'"
    failures=$((failures + 1))
  fi
}

# The fake server: $work/server/routes has "<url> <file>" lines, and "<url> -> <url>" lines for a
# redirect, which is followed as `--location` does. Every URL asked for is logged, and `--write-out`
# prints the URL it ended on.
mkdir -p "$work/server"
cat >"$work/curl" <<EOF
#!/usr/bin/env bash
out=""; url=""; write_out=""
while (( \$# )); do
  case "\$1" in
    --output) out="\$2"; shift 2 ;;
    --write-out) write_out="\$2"; shift 2 ;;
    --proto | --max-time) shift 2 ;;
    -*) shift ;;
    *) url="\$1"; shift ;;
  esac
done
while :; do
  echo "\$url" >>"$work/server/requests"
  target="\$(awk -v url="\$url" '\$1 == url && \$2 == "->" { print \$3 }' "$work/server/routes")"
  [[ -n "\$target" ]] || break
  url="\$target"
done
file="\$(awk -v url="\$url" '\$1 == url && \$2 != "->" { print \$2 }' "$work/server/routes")"
[[ -n "\$file" ]] || exit 22
cp "\$file" "\$out"
[[ -z "\$write_out" ]] || printf '%s' "\$url"
EOF
chmod +x "$work/curl"

sha256_of() { shasum -a 256 "$1" | cut -d' ' -f1; }

# Serves a manifest at $1 naming the file $2 under the url $3, with the sha256 $4 (the file's own by
# default), and the file at $5 (the url resolved by hand). GitHub's mobile-build.json at $commit
# records the same copy. Clears the request log and the output.
serve() {
  local manifest_url="$1" file="$2" url="$3" sha256="${4:-$(sha256_of "$2")}" file_url="$5"
  jq -n --arg url "$url" --arg sha256 "$sha256" \
    '{copies: [{protocol: 2, version: "2.0.0", sha256: "0000", url: "x"}, {protocol: 1, version: "1.3.0", sha256: $sha256, url: $url}]}' \
    >"$work/server/manifest.json"
  printf '%s %s\n%s %s\n' "$manifest_url" "$work/server/manifest.json" "$file_url" "$file" >"$work/server/routes"
  source_says "$commit" 1.3.0 "$sha256"
  : >"$work/server/requests"
  rm -rf "$work/out"
}

# GitHub's packages/sdk-core/mobile-build.json at commit $1 records version $2 and sha256 $3.
source_says() {
  jq -n --arg version "$2" --arg sha256 "$3" '{version: $version, sha256: $sha256}' >"$work/server/source-$1.json"
  echo "https://raw.githubusercontent.com/formbricks/formbricks/$1/packages/sdk-core/mobile-build.json $work/server/source-$1.json" \
    >>"$work/server/routes"
}

run() {
  BUNDLED_DIR="$work/out" CURL="$work/curl" "$script" --commit "$commit" "$@" >/dev/null 2>&1 && echo pass || echo fail
}

run_check() {
  BUNDLED_DIR="$1" CURL="$work/curl" "$script" --check >/dev/null 2>&1 && echo pass || echo fail
}

printf 'var formbricksSdkCore = { createSdkCore: function () {} };\n' >"$work/server/core.cjs"
core_sha="$(sha256_of "$work/server/core.cjs")"
manifest="https://app.formbricks.test/js/sdk/mobile.json"
file_url="https://app.formbricks.test/js/sdk/mobile.umd.cjs?v=${core_sha:0:12}"
commit="0123456789abcdef0123456789abcdef01234567"
source_url="https://raw.githubusercontent.com/formbricks/formbricks/$commit/packages/sdk-core/mobile-build.json"

# --check

# The committed copy, against GitHub's file at its recorded commit (served here from the file itself).
committed="$here/../../../packages/react-native/assets/sdk-core"
committed_commit="$(jq -r '.commit // ""' "$committed/mobile-build.json")"
: >"$work/server/routes"
source_says "$committed_commit" "$(jq -r .version "$committed/mobile-build.json")" "$(jq -r .sha256 "$committed/mobile-build.json")"
check "the committed bundled copy matches its recorded hash and commit" pass "$(run_check "$committed")"

# A copy with a commit, for the --check cases.
mkdir -p "$work/checked"
cp "$work/server/core.cjs" "$work/checked/mobile.umd.cjs"
checked_sha="$(sha256_of "$work/checked/mobile.umd.cjs")"
with_commit() {
  jq -n --arg sha256 "$checked_sha" --arg commit "$1" '{version: "1.3.0", sha256: $sha256, commit: $commit}' \
    >"$work/checked/mobile-build.json"
  : >"$work/server/routes"
}
with_commit "$commit"
source_says "$commit" 1.3.0 "$checked_sha"
check "--check passes when the commit records the same copy" pass "$(run_check "$work/checked")"
jq -n --arg sha256 "$checked_sha" '{version: "1.3.0", sha256: $sha256}' >"$work/checked/mobile-build.json"
check "--check fails without a commit" fail "$(run_check "$work/checked")"
with_commit "0123ABC"
source_says "0123ABC" 1.3.0 "$checked_sha"
check "--check fails on a malformed commit" fail "$(run_check "$work/checked")"
with_commit "$commit"
source_says "$commit" 1.3.0 "$(printf 'b%.0s' {1..64})"
check "--check fails when the commit records another sha256" fail "$(run_check "$work/checked")"
with_commit "$commit"
source_says "$commit" 1.2.0 "$checked_sha"
check "--check fails when the commit records another version" fail "$(run_check "$work/checked")"
with_commit "$commit"
check "--check fails when the commit's file can't be read" fail "$(run_check "$work/checked")"

mkdir -p "$work/tampered"
cp "$here/../../../packages/react-native/assets/sdk-core/mobile"* "$work/tampered/"
printf '// edited by hand\n' >>"$work/tampered/mobile.umd.cjs"
check "--check fails on a file that no longer matches" fail \
  "$(BUNDLED_DIR="$work/tampered" "$script" --check >/dev/null 2>&1 && echo pass || echo fail)"

# Updating

serve "$manifest" "$work/server/core.cjs" "mobile.umd.cjs?v=${core_sha:0:12}" "" "$file_url"
check "downloads the copy for protocol 1" pass "$(run "$manifest")"
check "resolves the relative url against the manifest, then reads the commit's record" "$manifest $file_url $source_url" \
  "$(paste -sd' ' "$work/server/requests")"
check "writes the file as served" "$core_sha" "$(sha256_of "$work/out/mobile.umd.cjs")"
check "records its version, sha256 and commit" "1.3.0 $core_sha $commit" \
  "$(jq -r '"\(.version) \(.sha256) \(.commit)"' "$work/out/mobile-build.json")"
check "the written copy passes --check" pass "$(run_check "$work/out")"

serve "$manifest" "$work/server/core.cjs" "/js/sdk/core.cjs" "" "https://app.formbricks.test/js/sdk/core.cjs"
check "resolves a root-relative url" pass "$(run "$manifest")"

serve "$manifest" "$work/server/core.cjs" "?copy=1" "" "$manifest?copy=1"
check "resolves a query-only url against the manifest itself" pass "$(run "$manifest")"

serve "$manifest" "$work/server/core.cjs" "mobile.umd.cjs?v=${core_sha:0:12}" "$(printf 'a%.0s' {1..64})" "$file_url"
check "a hash mismatch fails" fail "$(run "$manifest")"
check "a hash mismatch writes nothing" no "$([[ -e "$work/out" ]] && echo yes || echo no)"

for other in "https://cdn.test/mobile.umd.cjs" "//cdn.test/mobile.umd.cjs" "http://app.formbricks.test/mobile.umd.cjs"; do
  serve "$manifest" "$work/server/core.cjs" "$other" "" "$other"
  check "refuses a file on another origin: $other" fail "$(run "$manifest")"
  check "never fetches it: $other" "$manifest" "$(paste -sd' ' "$work/server/requests")"
done

serve "$manifest" "$work/server/core.cjs" "https://app.formbricks.test:443/js/sdk/core.cjs" "" \
  "https://app.formbricks.test:443/js/sdk/core.cjs"
check "takes the default https port as the same origin" pass "$(run "$manifest")"

serve "$manifest" "$work/server/core.cjs" "mobile.umd.cjs?v=${core_sha:0:12}" "" "https://app.formbricks.test/js/sdk/core.cjs"
echo "$file_url -> https://app.formbricks.test/js/sdk/core.cjs" >>"$work/server/routes"
check "follows a redirect on the same origin" pass "$(run "$manifest")"

serve "$manifest" "$work/server/core.cjs" "mobile.umd.cjs?v=${core_sha:0:12}" "" "https://cdn.test/core.cjs"
echo "$file_url -> https://cdn.test/core.cjs" >>"$work/server/routes"
check "refuses a file redirected to another origin" fail "$(run "$manifest")"
check "a refused redirect writes nothing" no "$([[ -e "$work/out" ]] && echo yes || echo no)"

serve "https://cdn.test/mobile.json" "$work/server/core.cjs" "$file_url" "" "$file_url"
echo "$manifest -> https://cdn.test/mobile.json" >>"$work/server/routes"
check "refuses a manifest redirected to another origin" fail "$(run "$manifest")"

serve "$manifest" "$work/server/core.cjs" "mobile.umd.cjs?v=${core_sha:0:12}" "" "$file_url"
source_says "$commit" 1.3.0 "$(printf 'c%.0s' {1..64})"
check "refuses a commit that records another sha256" fail "$(run "$manifest")"
check "a refused commit writes nothing" no "$([[ -e "$work/out" ]] && echo yes || echo no)"

serve "$manifest" "$work/server/core.cjs" "mobile.umd.cjs?v=${core_sha:0:12}" "" "$file_url"
check "refuses an update without --commit" fail \
  "$(BUNDLED_DIR="$work/out" CURL="$work/curl" "$script" "$manifest" >/dev/null 2>&1 && echo pass || echo fail)"
check "fetches nothing without --commit" "" "$(paste -sd' ' "$work/server/requests")"
check "refuses a malformed --commit" fail \
  "$(BUNDLED_DIR="$work/out" CURL="$work/curl" "$script" --commit 0123 "$manifest" >/dev/null 2>&1 && echo pass || echo fail)"
check "a refused --commit writes nothing" no "$([[ -e "$work/out" ]] && echo yes || echo no)"

serve "$manifest" "$work/server/core.cjs" "x" "" "$file_url"
check "fails when the file is missing" fail "$(run "$manifest")"
check "refuses an http manifest" fail "$(run "http://app.formbricks.test/js/sdk/mobile.json")"
check "fails when the manifest is missing" fail "$(run "https://app.formbricks.test/other.json")"
check "fails when no copy has the protocol" fail "$(PROTOCOL=3 run "$manifest")"

exit "$failures"
