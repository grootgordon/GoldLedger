#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Compatibility entry point. Never sync an online build into either offline app.
case "${1:-}" in
  android) exec node scripts/native-review.mjs android ;;
  ios) exec bash native/apple/build.sh ios-project ;;
  *) echo '请选择 android 或 ios' >&2; exit 2 ;;
esac
