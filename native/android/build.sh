#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out="../../dist/native/android"
wrapper="../../android/gradlew"
mkdir -p "$out"
command=(bash "$wrapper")
if [[ -n "${GOLD_ANDROID_GRADLE_BIN:-}" ]]; then
  [[ -x "$GOLD_ANDROID_GRADLE_BIN" ]] || exit 2
  command=("$GOLD_ANDROID_GRADLE_BIN")
fi
command+=(--no-daemon -p "$PWD")
if [[ "${GOLD_ANDROID_OFFLINE:-}" == 1 ]]; then command+=(--offline); fi

case "${1:-debug}" in
  test)
    "${command[@]}" testDebugUnitTest lintDebug
    ;;
  device)
    "${command[@]}" assembleDebug assembleDebugAndroidTest
    ;;
  debug)
    "${command[@]}" testDebugUnitTest assembleDebug
    bash verify-apk.sh debug build/outputs/apk/debug/GoldLedgerAndroid-debug.apk
    cp build/outputs/apk/debug/GoldLedgerAndroid-debug.apk "$out/GoldLedger-Android-native-debug.apk"
    ;;
  release)
    "${command[@]}" testDebugUnitTest lintRelease assembleRelease
    bash verify-apk.sh release build/outputs/apk/release/GoldLedgerAndroid-release-unsigned.apk
    cp build/outputs/apk/release/GoldLedgerAndroid-release-unsigned.apk "$out/GoldLedger-Android-native-unsigned.apk"
    ;;
  *)
    printf '%s\n' 'Usage: bash native/android/build.sh test|device|debug|release' >&2
    exit 2
    ;;
esac
