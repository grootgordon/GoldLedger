#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${GOLD_ANDROID_EMULATOR:?Set the serial of an isolated empty emulator}"
: "${GOLD_ANDROID_FIXTURE:?Set an isolated local test fixture outside the repository}"
[[ "${GOLD_ANDROID_TEST:-}" == 1 && "$GOLD_ANDROID_EMULATOR" =~ ^emulator-[0-9]+$ ]] || exit 2
minimum_sdk=29
scenario="${GOLD_ANDROID_CASE:-dailyBook}"
case "$scenario" in
    dailyBook|workflow|collaboration|crossNative|jointJourney|saleConflict|transferConflict|readingPosition) suite=DeviceTest ;;
    access|sharedDevice|accessRecovery|revokedPayments|guestTransitions) suite=AccessTest ;;
    uncertain|imageTransport|imageDraft|queryRecovery|slowSave|revokedContent|restoreCancel|foregroundGate) suite=RecoveryTest ;;
    photosAndExport|paymentSafety) suite=MediaTest ;;
    largeControls|readingScale|findParty|softKeyboard|fontChoice) suite=WindowTest ;;
    startup|performance|volumePerformance|scrolling) suite=LatencyTest ;;
    vaultRecovery)
        # This case exercises the .new file used by AtomicFile on Android 11 and later.
        minimum_sdk=30
        suite=AccessTest
        ;;
    *) printf '%s\n' 'Unknown isolated test case' >&2; exit 2 ;;
esac
adb="${ANDROID_HOME:?Set ANDROID_HOME}/platform-tools/adb"
package=org.goldledger.nativeapp.debug
function ledger_emulator() { "$adb" -s "$GOLD_ANDROID_EMULATOR" "$@"; }
[[ "$(ledger_emulator shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]] || exit 2
[[ "$(ledger_emulator shell getprop ro.build.version.sdk | tr -d '\r')" -ge "$minimum_sdk" ]] || exit 2
if [[ "${1:-}" != --built ]]; then
    bash build.sh device
fi
port=$(node -e '
  const f=JSON.parse(require("node:fs").readFileSync(process.env.GOLD_ANDROID_FIXTURE, "utf8"))
  if(!/^http:\/\/127[.]0[.]0[.]1:[1-9][0-9]{1,4}$/.test(f.origin) || !f.username || !f.password) process.exit(2)
  const relay=process.env.GOLD_ANDROID_RELAY_PORT
  if (relay && !/^[1-9][0-9]{1,4}$/.test(relay)) process.exit(2)
  console.log(relay || new URL(f.origin).port)
')
function ledger_test_cleanup() {
    ledger_emulator exec-out run-as "$package" rm cache/gl_fixture >/dev/null 2>&1 || true
    ledger_emulator exec-out run-as "$package" rm cache/ledger_timings >/dev/null 2>&1 || true
    ledger_emulator exec-out run-as "$package" rm cache/ledger_starts >/dev/null 2>&1 || true
    ledger_emulator reverse --remove "tcp:$port" >/dev/null 2>&1 || true
}
ledger_emulator reverse --no-rebind "tcp:$port" "tcp:$port"
trap ledger_test_cleanup EXIT
ledger_emulator install -r build/outputs/apk/debug/GoldLedgerAndroid-debug.apk
ledger_emulator install -r -t build/outputs/apk/androidTest/debug/GoldLedgerAndroid-debug-androidTest.apk
node -e '
  const {origin,username,password,secondUsername,secondPassword}=JSON.parse(
    require("node:fs").readFileSync(process.env.GOLD_ANDROID_FIXTURE, "utf8"))
  const relay=process.env.GOLD_ANDROID_RELAY_PORT
  const volume=process.env.GOLD_ANDROID_CASE==="volumePerformance"
  if (volume && (relay || !secondUsername || !secondPassword || secondUsername===username)) process.exit(2)
  process.stdout.write(JSON.stringify({origin:relay?"http://127.0.0.1:"+relay:origin,username,password,
    relay:Boolean(relay),...(volume?{secondUsername,secondPassword}:{})}))
' | ledger_emulator shell -T "run-as $package sh -c 'cat > cache/gl_fixture'"
result=$(ledger_emulator shell am instrument -w -e ledger isolated \
  -e class "org.goldledger.nativeapp.$suite#$scenario" \
  "$package.test/androidx.test.runner.AndroidJUnitRunner")
if [[ "$scenario" == performance || "$scenario" == volumePerformance || "$scenario" == scrolling ]]; then
    printf '%s\n' 'Times in milliseconds. Name, count, mean, P50, P95, P99, max.'
    ledger_emulator exec-out run-as "$package" cat cache/ledger_timings |
        grep -E '^[a-z_]+ [0-9]+( [0-9]+[.][0-9]{2}){0,5}$' || true
fi
if grep -q 'OK (1 test)' <<<"$result"; then
    if [[ "$scenario" == performance || "$scenario" == volumePerformance ]]; then
        ledger_emulator exec-out run-as "$package" rm -f cache/ledger_starts >/dev/null
        for run in {1..20}; do
            cold=$(ledger_emulator shell am instrument -w -e ledger isolated-start \
                -e class 'org.goldledger.nativeapp.ColdHomeTest#start' \
                "$package.test/androidx.test.runner.AndroidJUnitRunner")
            if ! grep -q 'OK (1 test)' <<<"$cold"; then
                printf 'Fresh process launch %s failed\n' "$run" >&2
                exit 1
            fi
        done
        ledger_emulator exec-out run-as "$package" cat cache/ledger_starts | node -e '
          const rows=require("node:fs").readFileSync(0,"utf8").trim().split("\n").map(x=>x.split(" ").map(Number))
          if(rows.length!==20 || new Set(rows.map(row=>row[0])).size!==20 ||
            !rows.every(row=>row.length===2 && row.every(n=>Number.isSafeInteger(n) && n>0))) process.exit(2)
          const values=rows.map(row=>row[1]/1e6).sort((a,b)=>a-b)
          const mean=values.reduce((sum,n)=>sum+n,0)/values.length
          const samples=[mean,...[.5,.95,.99,1].map(p=>values[Math.ceil(values.length*p)-1])]
          console.log("fresh_process_home",values.length,...samples.map(n=>n.toFixed(2)))
        '
    fi
    if [[ "$scenario" == startup ]]; then
        node test-startup.mjs 3
    elif [[ "${GOLD_ANDROID_STARTUP:-}" == 1 && ( "$scenario" == performance || "$scenario" == volumePerformance ) ]]; then
        node test-startup.mjs 20
    fi
    printf '%s\n' 'Android isolated test passed'
else
    # Do not echo the instrumentation view tree, which may include input values.
    grep -E 'Timed out waiting|Vertical clip|Split quantity|Ellipsis|at org[.]goldledger[.]nativeapp[.][A-Za-z]+(Test|Harness)[.]|FAILURES|Tests run|INSTRUMENTATION_FAILED|Process crashed' <<<"$result" || true
    exit 1
fi
