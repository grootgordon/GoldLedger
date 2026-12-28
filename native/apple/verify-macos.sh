#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out="../../dist/native/apple"
app=${1:-"$out/GoldLedgerOnline.app"}
archive=${2:-"$out/GoldLedger-macOS-universal.zip"}
info="$app/Contents/Info.plist"
bin="$app/Contents/MacOS/GoldLedgerOnline"
privacy="$app/Contents/Resources/PrivacyInfo.xcprivacy"
reject_macos_package() { printf '%s\n' "$1" >&2; exit 1; }

test -f "$archive" && test -x "$bin" || reject_macos_package '未找到 macOS 通用包'
plutil -lint "$info" "$privacy" >/dev/null
test "$(plutil -extract CFBundleIdentifier raw "$info")" = org.goldledger.online.native.macos
test "$(plutil -extract CFBundleShortVersionString raw "$info")" = 1.0.0
test "$(plutil -extract CFBundleVersion raw "$info")" = 2
test "$(plutil -extract LSMinimumSystemVersion raw "$info")" = 12.0
test "$(plutil -extract NSPrivacyTracking raw "$privacy")" = false
if plutil -extract NSAppTransportSecurity xml1 -o - "$info" >/dev/null 2>&1; then
  reject_macos_package '联网客户端不应含传输安全例外'
fi
if [[ -n "${GOLD_SERVICE_ORIGIN:-}" ]]; then
  expected=$(node Scripts/origin.mjs)
  test "$(plutil -extract GoldServiceOrigin raw "$info")" = "$expected" || reject_macos_package '私有地址与构建参数不匹配'
elif plutil -extract GoldServiceOrigin raw "$info" >/dev/null 2>&1; then
  reject_macos_package '公共构建中发现站点地址'
fi
lipo "$bin" -verify_arch x86_64 arm64
codesign --verify --strict --all-architectures "$app"
links=$(otool -arch all -L "$bin")
if grep -Ei 'WebKit|Capacitor|WebView|XCTest' <<<"$links" >/dev/null; then
  reject_macos_package '原生应用不应链接网页容器或测试框架'
fi
if LC_ALL=C grep -aEq '(/(Users|home)/[^/[:space:]]+/|GL_LOCAL_TEST|GL_DEMO|GoldLedgerDemo|demo/local[.]cjs|127[.]0[.]0[.]1|AppleChecks|LoopbackAuthority|SecTrustSetAnchorCertificates|GoldLedgerOnlineUITests)' "$bin"; then
  reject_macos_package '通用包中发现本机路径、测试标识、回环地址或测试证书处理'
fi

# Only verify a package from this target. Compare files without extracting a zip onto disk.
unzip -tqq "$archive" >/dev/null
files=(
  Contents/Info.plist Contents/MacOS/GoldLedgerOnline
  Contents/Resources/GoldLedger.icns Contents/Resources/LICENSE.txt
  Contents/Resources/PrivacyInfo.xcprivacy Contents/_CodeSignature/CodeResources
)
entries=$(unzip -Z -1 "$archive" | grep -v '/$' | LC_ALL=C sort)
expected=$(printf 'GoldLedgerOnline.app/%s\n' "${files[@]}" | LC_ALL=C sort)
test "$entries" = "$expected" || reject_macos_package '内部候选归档含意外文件或缺少资源'
for file in "${files[@]}"; do
  test -f "$app/$file" && test ! -L "$app/$file" || reject_macos_package '应用目录结构异常'
  unzip -p "$archive" "GoldLedgerOnline.app/$file" | cmp -s - "$app/$file" || reject_macos_package '归档和应用内容不一致'
done
echo '通过 · 两种架构、签名完整性、独立标识、依赖、资源和归档逐文件一致'
