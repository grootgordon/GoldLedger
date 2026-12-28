#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")"
source Scripts/ios-tools.sh
root=$(cd ../.. && pwd)
out="$root/dist/native/apple"
mkdir -p "$out"
work=$(mktemp -d /tmp/gl-apple-build.XXXXXX)
trap 'rm -rf "$work"' EXIT

# Only a public HTTPS origin may be provisioned, never a token, account, path or query.
origin=""
if [[ -n "${GOLD_SERVICE_ORIGIN:-}" ]]; then
  origin=$(node Scripts/origin.mjs)
fi

make_macos() {
  local arch size twice base icon app executable sdk
  sdk=$(xcrun --sdk macosx --show-sdk-path)
  app="$work/GoldLedgerOnline.app"
  executable="$app/Contents/MacOS/GoldLedgerOnline"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$work/GoldLedger.iconset"
  cp Resources/macOS.plist "$app/Contents/Info.plist"
  if [[ -n "$origin" ]]; then
    plutil -insert GoldServiceOrigin -string "$origin" "$app/Contents/Info.plist"
  fi
  cp Resources/PrivacyInfo.xcprivacy "$app/Contents/Resources"
  cp "$root/LICENSE" "$app/Contents/Resources/LICENSE.txt"
  icon="$root/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"
  for size in 16 32 128 256 512; do
    base="$work/GoldLedger.iconset/icon_${size}x${size}"
    twice=$((size * 2))
    sips -z "$size" "$size" "$icon" --out "$base.png" >/dev/null
    sips -z "$twice" "$twice" "$icon" --out "$base@2x.png" >/dev/null
  done
  iconutil -c icns "$work/GoldLedger.iconset" -o "$app/Contents/Resources/GoldLedger.icns"
  for arch in x86_64 arm64; do
    echo "正在构建 macOS $arch"
    xcrun --sdk macosx swiftc -swift-version 5 -target "$arch-apple-macosx12.0" -sdk "$sdk" \
      -module-name GoldLedgerOnline -parse-as-library -Osize -whole-module-optimization \
      -file-prefix-map "$PWD=." -debug-prefix-map "$PWD=." -Xlinker -dead_strip \
      Sources/*.swift -o "$work/$arch"
  done
  lipo -create "$work/x86_64" "$work/arm64" -output "$executable"
  lipo "$executable" -verify_arch x86_64 arm64
  if LC_ALL=C grep -aFq "$root/" "$executable"; then
    echo '产物包含本地路径，停止打包' >&2
    return 1
  fi
  codesign --force --sign - "$app"
  codesign --verify --strict "$app"
  ditto -c -k --norsrc --keepParent "$app" "$work/GoldLedger-macOS-universal.zip"
  bash verify-macos.sh "$app" "$work/GoldLedger-macOS-universal.zip"
  if [[ -d "$out/GoldLedgerOnline.app" ]]; then mv "$out/GoldLedgerOnline.app" "$work/previous.app"; fi
  mv "$app" "$out/"
  mv "$work/GoldLedger-macOS-universal.zip" "$out/"
  echo '已生成 macOS 通用包，使用本地临时签名。'
}

prepare_ios() {
  node Tests/project.cjs
  node Scripts/prepare-ios.cjs "$work/GoldLedgerOnline"
  node Tests/project.cjs "$work/GoldLedgerOnline"
  (
    cd "$work/GoldLedgerOnline"
    run_ios_step '配置与资源' plutil -lint Resources/*.plist Resources/*.xcprivacy GoldLedgerOnline.xcodeproj/project.pbxproj
    run_ios_step '共享方案' xmllint --noout GoldLedgerOnline.xcodeproj/xcshareddata/xcschemes/GoldLedgerOnline.xcscheme
    run_ios_step '源码语法' env -u SDKROOT "$(xcrun --find swiftc)" -frontend -parse -target arm64-apple-ios15.0 \
      Sources/*.swift Tests/UITests/*.swift
  )
}

archive_ios_project() {
  prepare_ios
  local archive="$work/GoldLedger-iOS-project.zip"
  ditto -c -k --norsrc --keepParent "$work/GoldLedgerOnline" "$archive"
  ditto -x -k "$archive" "$work/reopened"
  diff -rq "$work/GoldLedgerOnline" "$work/reopened/GoldLedgerOnline"
  mv "$archive" "$out/"
  echo '已生成 iOS 独立源码工程包，仍需在完整 Xcode 中编译和运行。'
}

verify_ios_application() {
  local info="$1/Info.plist" bin="$1/GoldLedgerOnline" privacy="$1/PrivacyInfo.xcprivacy"
  local actual="" links
  test -x "$bin"
  plutil -lint "$info" "$privacy" >/dev/null
  test "$(plutil -extract CFBundleIdentifier raw "$info")" = org.goldledger.online.native.ios
  test "$(plutil -extract CFBundleShortVersionString raw "$info")" = 1.0.0
  test "$(plutil -extract CFBundleVersion raw "$info")" = 2
  test "$(plutil -extract NSPrivacyTracking raw "$privacy")" = false
  if plutil -extract NSAppTransportSecurity xml1 -o - "$info" >/dev/null 2>&1; then
    echo 'iOS 包中不应包含传输安全例外' >&2
    return 1
  fi
  if plutil -extract GoldServiceOrigin xml1 -o - "$info" >/dev/null 2>&1; then
    actual=$(plutil -extract GoldServiceOrigin raw "$info")
  fi
  test "$actual" = "$origin"
  links=$(otool -arch all -L "$bin")
  if grep -Ei 'WebKit|Capacitor|WebView|XCTest' <<<"$links" >/dev/null; then
    echo 'iOS 应用不应链接网页容器或测试框架' >&2
    return 1
  fi
  if LC_ALL=C grep -aEq '(/(Users|home)/[^/[:space:]]+/|GL_LOCAL_TEST|127[.]0[.]0[.]1|AppleChecks|LoopbackAuthority|SecTrustSetAnchorCertificates|GoldLedgerOnlineUITests)' "$bin"; then
    echo 'iOS 包中发现本机路径、测试标识、回环地址或测试证书处理' >&2
    return 1
  fi
}

make_ios() {
  if ! xcrun --sdk iphonesimulator --show-sdk-path >/dev/null 2>&1; then
    echo '构建 iOS 模拟器包需要完整 Xcode 和模拟器 SDK。' >&2
    return 1
  fi
  prepare_ios
  local project="$work/GoldLedgerOnline/GoldLedgerOnline.xcodeproj"
  run_ios_step '模拟器目标编译' xcodebuild -quiet -project "$project" -scheme GoldLedgerOnline \
    -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$work/DerivedData" CODE_SIGNING_ALLOWED=NO ONLY_ACTIVE_ARCH=NO \
    "GOLD_SERVICE_ORIGIN=$origin" build
  local app="$work/DerivedData/Build/Products/Release-iphonesimulator/GoldLedgerOnline.app"
  verify_ios_application "$app"
  if [[ "$1" == "ios-check" || "$1" == "ios-ui" ]]; then
    run_ios_step '设备目标编译' xcodebuild -quiet -project "$project" -scheme GoldLedgerOnline \
      -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
      -derivedDataPath "$work/DerivedData" CODE_SIGNING_ALLOWED=NO ONLY_ACTIVE_ARCH=NO \
      "GOLD_SERVICE_ORIGIN=$origin" build
    local device="$work/DerivedData/Build/Products/Release-iphoneos/GoldLedgerOnline.app"
    run_ios_step '设备架构' lipo "$device/GoldLedgerOnline" -verify_arch arm64
    verify_ios_application "$device"
    echo '已编译 iOS 设备用 ARM64 文件，未签名。'
    run_ios_step '模拟器临时签名' codesign --force --sign - "$app"
    run_ios_step '模拟器签名完整性' codesign --verify --strict --all-architectures "$app"
    if [[ "$1" == "ios-ui" ]]; then
      node Tests/simulator.cjs "$app" "$work/UITestDerivedData" "$project"
    else
      node Tests/simulator.cjs "$app"
    fi
  fi
  ditto -c -k --norsrc --keepParent "$app" "$work/GoldLedger-iOS-simulator.zip"
  mv "$work/GoldLedger-iOS-simulator.zip" "$out/"
  echo '已生成 iOS 模拟器包。'
}

case "${1:-macos}" in
  macos) make_macos ;;
  ios-project) archive_ios_project ;;
  ios|ios-check|ios-ui) make_ios "$1" ;;
  *) echo '用法 bash native/apple/build.sh macos|ios-project|ios|ios-check|ios-ui' >&2; exit 2 ;;
esac
