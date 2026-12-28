#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
mkdir -p dist
work=$(mktemp -d dist/.demo.XXXXXX)
trap 'rm -r -- "$work"' EXIT
app="$work/GoldLedgerDemo.app"
dest="dist/黄金账户演示.app"
plist="$app/Contents/Info.plist"
bundle=org.goldledger.local.demo
if [[ -L "$dest" ]] || { [[ -e "$dest" ]] && [[ $(plutil -extract CFBundleIdentifier raw -o - "$dest/Contents/Info.plist") != "$bundle" ]]; }; then
  echo '同名文件不属于演示应用，已保留原文件。' >&2
  exit 1
fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$work/GoldLedger.iconset"
cp native/apple/Resources/macOS.plist "$plist"
plutil -replace CFBundleName -string '黄金账户演示' "$plist"
plutil -replace CFBundleDisplayName -string '黄金账户 · 本机演示' "$plist"
plutil -replace CFBundleIdentifier -string "$bundle" "$plist"
plutil -replace CFBundleExecutable -string GoldLedgerDemo "$plist"
cp native/apple/Resources/PrivacyInfo.xcprivacy "$app/Contents/Resources/"
cp LICENSE "$app/Contents/Resources/LICENSE.txt"
icon=ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
for size in 16 32 128 256 512; do
  base="$work/GoldLedger.iconset/icon_${size}x${size}"
  twice=$((size*2))
  sips -z "$size" "$size" "$icon" --out "$base.png" >/dev/null
  sips -z "$twice" "$twice" "$icon" --out "$base@2x.png" >/dev/null
done
iconutil -c icns "$work/GoldLedger.iconset" -o "$app/Contents/Resources/GoldLedger.icns"
xcrun --sdk macosx swiftc -swift-version 5 -parse-as-library -target "$(uname -m)-apple-macosx12.0" \
  -sdk "$(xcrun --sdk macosx --show-sdk-path)" -Onone -whole-module-optimization -D GL_LOCAL_TEST -D GL_DEMO \
  -module-name GoldLedgerDemo -file-prefix-map "$PWD=." -debug-prefix-map "$PWD=." \
  native/apple/Sources/*.swift demo/Desk.swift demo/Scenes.swift -o "$app/Contents/MacOS/GoldLedgerDemo"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
if [[ -d "$dest" ]]; then mv "$dest" "$work/previous.app"; fi
if ! mv "$app" "$dest"; then
  if [[ -d "$work/previous.app" ]]; then mv "$work/previous.app" "$dest"; fi
  exit 1
fi
launcher="dist/浏览器备用演示.command"
if [[ ! -e "$launcher" && ! -L "$launcher" ]] || { [[ -f "$launcher" && ! -L "$launcher" ]] &&
   grep -Fqx '# GoldLedger browser demonstration launcher' "$launcher"; }; then
  install -m 700 demo/browser.sh "$work/browser.command"
  mv "$work/browser.command" "$launcher"
else
  echo '已有其他同名文件。请直接用 npm run demo:browser 运行备用演示。' >&2
fi
echo '已生成 dist/黄金账户演示.app，限当前项目本机使用。'
