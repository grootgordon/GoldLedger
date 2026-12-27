#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset GOLD_ONLINE GOLD_DESKTOP GOLD_SERVICE_ORIGIN
npm run privacy
npm run build
npm test
./node_modules/.bin/cap sync android
(cd android && bash gradlew --no-daemon :app:testDebugUnitTest :app:assembleRelease)
node scripts/check-android-release.mjs
