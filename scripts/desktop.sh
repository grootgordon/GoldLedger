#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
GOLD_ONLINE=1 GOLD_DESKTOP=1 node scripts/build.mjs
mkdir -p dist
out="$PWD/dist"
cd desktop
node ../scripts/desktop-licenses.mjs
cp www/licenses/desktop.txt "$out/GoldLedger-licenses.txt"
build=(go build -trimpath -buildvcs=false -tags desktop,production)
for arch in amd64 arm64; do
  GOOS=windows GOARCH="$arch" CGO_ENABLED=0 "${build[@]}" -ldflags="-s -w -H windowsgui" \
    -o "$out/GoldLedger-Windows-$arch.exe" .
done
if [[ "$(uname -s)" != Darwin ]]; then exit 0; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for arch in amd64 arm64; do
  GOOS=darwin GOARCH="$arch" CGO_ENABLED=1 CGO_LDFLAGS="-framework UniformTypeIdentifiers" \
    "${build[@]}" -ldflags="-s -w" -o "$tmp/$arch" .
done
app="$out/GoldLedger.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$tmp/GoldLedger.iconset"
lipo -create "$tmp/amd64" "$tmp/arm64" -output "$app/Contents/MacOS/GoldLedger"
cp Info.plist "$app/Contents/"
icon=../ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
for size in 16 32 128 256 512; do
  base="$tmp/GoldLedger.iconset/icon_${size}x${size}"
  sips -z "$size" "$size" "$icon" --out "$base.png" >/dev/null
  sips -z "$((size*2))" "$((size*2))" "$icon" --out "$base@2x.png" >/dev/null
done
iconutil -c icns "$tmp/GoldLedger.iconset" -o "$app/Contents/Resources/GoldLedger.icns"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
ditto -c -k --norsrc --keepParent "$app" "$out/GoldLedger-macOS-universal.zip"
