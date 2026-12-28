#!/usr/bin/env bash
# Invoked by ci-linux.sh after the app and test APKs have been built.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${GL_RUNNER:-} == github-hosted &&
   ${RUNNER_OS:-} == Linux && ${RUNNER_ARCH:-} == X64 &&
   ${GOLD_PG_TEST:-} == 1 && ${PGHOST:-} == /tmp/gl-ci.* && -d ${ANDROID_HOME:-} ]] || exit 2
cd "$(dirname "$0")/.."
work=$(mktemp -d /tmp/gl-avd.XXXXXXXX)
export ANDROID_USER_HOME="$work/mobile" ANDROID_EMULATOR_HOME="$work/mobile" ANDROID_AVD_HOME="$work/mobile/avd"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
export ADB_SERVER_SOCKET=tcp:5196 ANDROID_ADB_SERVER_PORT=5196 GOLD_ANDROID_EMULATOR=emulator-5580
export GOLD_ANDROID_FIXTURE="$work/settings.json" GOLD_ANDROID_TEST=1
function local_device() { adb -s "$GOLD_ANDROID_EMULATOR" "$@"; }
function stop_fixture() {
  if [[ -n ${fixture_pid:-} ]]; then
    kill -TERM "$fixture_pid" 2>/dev/null || true
    wait "$fixture_pid" || return 1
    fixture_pid=''
  fi
}
function clean_device() {
  stop_fixture || true
  if [[ -n ${device_pid:-} ]]; then
    kill -TERM "$device_pid" 2>/dev/null || true
    wait "$device_pid" || true
    adb kill-server >/dev/null 2>&1 || true
  fi
  rm -r -- "$work"
}
trap clean_device EXIT
mkdir -p "$ANDROID_AVD_HOME"
image='system-images;android-30;google_apis;x86_64'
echo '准备隔离模拟器'
[[ -e /dev/kvm ]]
sudo setfacl -m "u:$(id -u):rw" /dev/kvm
sdkmanager --install 'emulator' 'platform-tools' "$image" >"$work/sdk" 2>&1
avdmanager create avd -n GLCheck -k "$image" --device pixel_2 >"$work/create" 2>&1 <<<no
adb start-server >"$work/adb" 2>&1
emulator -avd GLCheck -no-window -no-audio -no-boot-anim -port 5580 -no-snapshot -no-metrics \
  -camera-back none -camera-front none -gpu swiftshader -accel on >"$work/emulator" 2>&1 &
device_pid=$!
until [[ $(local_device shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') == 1 ]]; do
  kill -0 "$device_pid"
  if (( SECONDS > 540 )); then echo '模拟器启动超时' >&2; exit 1; fi
  sleep 2
done
local_device shell 'settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0; settings put secure show_ime_with_hard_keyboard 1; wm size 720x1440; wm density 320' >/dev/null
function android_case() {
  export GOLD_ANDROID_CASE="$1"
  echo "检查 Android $GOLD_ANDROID_CASE"
  [[ ! -e $GOLD_ANDROID_FIXTURE ]]
  node tests/native-fixture.cjs --port=19789 --out="$GOLD_ANDROID_FIXTURE" >"$work/server" 2>&1 &
  fixture_pid=$!
  for (( tick=0; tick<300; tick++ )); do
    if [[ -s $GOLD_ANDROID_FIXTURE ]]; then break; fi
    kill -0 "$fixture_pid"
    sleep .25
  done
  [[ -s $GOLD_ANDROID_FIXTURE ]]
  case "$1" in
    uncertain|restoreCancel|foregroundGate|imageDraft|revokedContent|queryRecovery|slowSave|imageTransport)
      node native/android/test-relay.mjs --built >"$work/test" 2>&1 ;;
    *) bash native/android/test-device.sh --built >"$work/test" 2>&1 ;;
  esac
  grep -q '^Android isolated test passed' "$work/test"
  stop_fixture
}
for scenario in dailyBook access sharedDevice collaboration jointJourney paymentSafety photosAndExport transferConflict \
     saleConflict readingPosition uncertain imageDraft revokedContent accessRecovery revokedPayments \
     guestTransitions vaultRecovery fontChoice softKeyboard queryRecovery slowSave imageTransport restoreCancel foregroundGate workflow; do
  android_case "$scenario"
done
local_device shell 'settings put system font_scale 2.0; cmd uimode night yes' >/dev/null
for viewport in 640x1120 1120x640; do
  local_device shell wm size "$viewport" >/dev/null
  for scenario in largeControls readingScale findParty foregroundGate fontChoice softKeyboard sharedDevice workflow; do android_case "$scenario"; done
done
echo '模拟器项目通过，仍需真机、读屏和性能验收'
