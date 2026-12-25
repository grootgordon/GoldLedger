#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
command -v xcodebuild >/dev/null || { echo '需使用安装 Xcode 的 Mac'; exit 1; }
command -v pod >/dev/null || { echo '请先配置 CocoaPods'; exit 1; }
npm ci
npm test
npm run build
./node_modules/.bin/cap sync ios
xcodebuild -workspace ios/App/App.xcworkspace -scheme App -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath ios/DerivedData CODE_SIGNING_ALLOWED=NO build
echo '模拟器包位于 ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app'
