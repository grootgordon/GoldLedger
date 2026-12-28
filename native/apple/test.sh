#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")"
source Scripts/ios-tools.sh
work=$(mktemp -d /tmp/gl-apple-tests.XXXXXX)
trap 'rm -rf "$work"' EXIT
project=GoldLedgerOnline.xcodeproj
run_ios_step '配置与工程' plutil -lint Resources/*.plist Resources/*.xcprivacy "$project/project.pbxproj"
run_ios_step '共享方案' xmllint --noout "$project/xcshareddata/xcschemes/GoldLedgerOnline.xcscheme"
node Tests/project.cjs
node Scripts/prepare-ios.cjs "$work/GoldLedgerOnline"
node Tests/project.cjs "$work/GoldLedgerOnline"
node Tests/simulator-script.cjs
# Parse the iOS-only branches on a Mac with just Command Line Tools. Actual
# UIKit type checking and runtime tests are separate Xcode gates.
compiler=$(xcrun --find swiftc)
run_ios_step '源码语法' env -u SDKROOT "$compiler" -frontend -parse -target arm64-apple-ios15.0 Sources/*.swift Tests/UITests/*.swift
echo '通过 · iOS 目标源码语法解析，完整编译及运行需另验'
optimization=-Onone
for check in "$@"; do
  case "$check" in
    --press|--measure) optimization=-Osize ;;
  esac
done
swiftc -swift-version 5 -target "$(uname -m)-apple-macosx12.0" -parse-as-library \
  "$optimization" -whole-module-optimization -D GL_LOCAL_TEST -module-name AppleChecks \
  Sources/*.swift Tests/*.swift -o "$work/GoldLedgerChecks"
"$work/GoldLedgerChecks"
for check in "$@"; do
  case "$check" in
    --cross-native) node ../../tests/cross-native.cjs "$work/GoldLedgerChecks" ;;
    --postgres) node Tests/postgres.cjs "$work/GoldLedgerChecks" ;;
    --press) "$work/GoldLedgerChecks" --press ;;
    --measure) node Tests/postgres.cjs "$work/GoldLedgerChecks" --measure ;;
    --production) node Tests/production.cjs "$work/GoldLedgerChecks" ;;
    --render)
      "$work/GoldLedgerChecks" --render "$work/Checks"
      out="../../dist/native/apple"
      mkdir -p "$out"
      if [[ -d "$out/Checks" ]]; then mv "$out/Checks" "$work/previous-Checks"; fi
      mv "$work/Checks" "$out/Checks"
      ;;
    *) echo '用法 bash native/apple/test.sh [--postgres|--measure] [--production] [--render] [--press] [--cross-native]' >&2; exit 2 ;;
  esac
done
