#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/native-review.mjs windows
if [[ "$(uname -s)" == Darwin ]]; then
  node scripts/native-review.mjs apple
fi
