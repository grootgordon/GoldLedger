#!/usr/bin/env bash
set -euo pipefail
mode=${1:?Use debug, release or signed}
apk=${2:?Specify the APK to verify}
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
[[ -n "$sdk" && -f "$apk" ]] || exit 2
package=org.goldledger.nativeapp
case "$mode" in
  debug) package+=.debug ;;
  release|signed) ;;
  *) exit 2 ;;
esac
tools=""
for directory in "$sdk"/build-tools/{3[5-9],4[0-9]}.*; do
  if [[ -x "$directory/aapt" && -x "$directory/aapt2" && -x "$directory/apksigner" && -x "$directory/zipalign" ]]; then
    tools="$directory"
  fi
done
[[ -n "$tools" ]] || { echo 'Android build-tools 35 or newer required' >&2; exit 2; }
metadata=$("$tools/aapt" dump badging "$apk")
manifest=$("$tools/aapt" dump xmltree "$apk" AndroidManifest.xml)
network_id=$(sed -n 's/.*android:networkSecurityConfig.*=@\(0x[0-9a-f]*\)$/\1/p' <<<"$manifest")
[[ -n "$network_id" ]] || exit 1
network_file=$("$tools/aapt2" dump resources "$apk" | awk -v id="$network_id" '
  $1 == "resource" { hit=($2 == id && $3 == "xml/network") }
  hit && $2 == "(file)" { print $3 }
')
[[ "$network_file" == res/*.xml ]] || exit 1
network=$("$tools/aapt" dump xmltree "$apk" "$network_file")
parts=$(unzip -Z1 "$apk")
grep -Fq "package: name='$package'" <<<"$metadata"
grep -Fq "launchable-activity: name='org.goldledger.nativeapp.MainActivity'" <<<"$metadata"
grep -Fq "sdkVersion:'26'" <<<"$metadata"
grep -Fq "targetSdkVersion:'36'" <<<"$metadata"
grep -Fq "uses-permission: name='android.permission.INTERNET'" <<<"$metadata"
while IFS= read -r item; do
  [[ "$item" == "uses-permission: name='android.permission.INTERNET'" ||
     "$item" == "uses-permission: name='$package.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'" ]] || exit 1
done < <(grep '^uses-permission' <<<"$metadata")
grep -Eq 'android:allowBackup.*\)0x0$' <<<"$manifest"
grep -Eq 'android:usesCleartextTraffic.*\)0x0$' <<<"$manifest"
grep -Eq 'cleartextTrafficPermitted.*\)0x0$' <<<"$network"
if grep -Eq '^lib/|^assets/.*\.(js|html)$' <<<"$parts"; then exit 1; fi
grep -Fxq 'assets/NOTICE.txt' <<<"$parts"
grep -Fxq 'META-INF/androidx/annotation/annotation/LICENSE.txt' <<<"$parts"
unzip -p "$apk" assets/LICENSE-GoldLedger.txt | cmp -s - "$(dirname "$0")/../../LICENSE"
if [[ "$mode" == debug ]]; then
  grep -Fxq 'application-debuggable' <<<"$metadata"
  grep -Fq '"127.0.0.1"' <<<"$network"
  grep -Fq '"localhost"' <<<"$network"
  [[ $(grep -c 'E: domain (' <<<"$network") == 2 ]] || exit 1
else
  for profile in assets/dexopt/baseline.prof assets/dexopt/baseline.profm; do
    grep -Fxq "$profile" <<<"$parts"
    [[ $(unzip -p "$apk" "$profile" | wc -c) -gt 8 ]] || exit 1
  done
  if grep -Fq 'application-debuggable' <<<"$metadata"; then exit 1; fi
  if grep -Eq 'domain-config|cleartextTrafficPermitted.*\)0xffffffff' <<<"$network"; then exit 1; fi
fi
"$tools/zipalign" -c -P 16 4 "$apk"
if [[ "$mode" == release ]]; then
  if "$tools/apksigner" verify "$apk" >/dev/null 2>&1; then exit 1; fi
else
  "$tools/apksigner" verify "$apk"
fi
echo "Android $mode APK verified"
