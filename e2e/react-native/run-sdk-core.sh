#!/usr/bin/env bash
# Runs SDK Core's conformance script in the SDK's real hidden WebView
# (apps/playground/e2e/sdk-core-conformance.e2e.js) on the playground that
# `run-journey.sh <platform> build` built. It needs no Formbricks server: the spec serves the
# script's own test server on port 3457.
#   e2e/react-native/run-sdk-core.sh android   on the booted emulator (adb sees it)
#   e2e/react-native/run-sdk-core.sh ios       on an iPhone simulator Detox boots
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
case "${1:-}" in
  android) configuration=android.emu.release ;;
  ios) configuration=ios.sim.release ;;
  *)
    echo "usage: $0 android|ios" >&2
    exit 2
    ;;
esac

cd "${root}/apps/playground"
export DETOX_ARTIFACTS_DIR="${root}/e2e/react-native/artifacts"
echo "==> Running the SDK Core conformance script on $1" >&2
pnpm exec detox test --configuration "${configuration}" --cleanup e2e/sdk-core-conformance.e2e.js
