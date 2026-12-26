#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export GOLD_ONLINE=1
npm run build
mkdir -p dist
case "${1:-}" in
  android)
    ./node_modules/.bin/cap sync android
    (cd android && bash gradlew --no-daemon :app:assembleDebug)
    cp android/app/build/outputs/apk/debug/app-debug.apk dist/GoldLedger-Android-online-debug.apk
    ;;
  ios)
    ./node_modules/.bin/cap sync ios
    xcodebuild -workspace ios/App/App.xcworkspace -scheme App -configuration Debug \
      -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
      -derivedDataPath ios/DerivedData CODE_SIGNING_ALLOWED=NO \
      PRODUCT_BUNDLE_IDENTIFIER=com.example.goldledger.online build
    ditto -c -k --keepParent ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app dist/GoldLedger-iOS-simulator.zip
    ;;
  *) echo '请选择 android 或 ios' >&2; exit 1;;
esac
