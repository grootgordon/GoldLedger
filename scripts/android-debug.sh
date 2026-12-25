#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
command -v javac >/dev/null || { echo '请设置 JDK 21 并将 javac 加入 PATH'; exit 1; }
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ ! -f android/local.properties && ! -f "$sdk/platforms/android-36/android.jar" ]]; then
  echo '请在 Android Studio 中安装 Android SDK Platform 36，并设置 ANDROID_HOME 或 android/local.properties'
  exit 1
fi
npm ci
npm test
npm run build
./node_modules/.bin/cap sync android
cd android
bash gradlew --no-daemon :app:assembleDebug
echo '调试包位于 android/app/build/outputs/apk/debug/app-debug.apk'
