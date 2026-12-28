// Contract test for the CI wrapper only. The fake simctl is never an iOS run.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { resolve } = require('node:path')
const { verify, runtimeFor, typeFor, testArguments } = require('./simulator.cjs')
delete process.env.GOLD_IOS_RUNTIME
delete process.env.GOLD_IOS_DEVICE

const runtime = {
  identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-1', version: '18.1', isAvailable: true
}
const phone = {
  identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation', name: 'iPhone SE (3rd generation)'
}
const tablet = {
  identifier: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro', name: 'iPad Pro'
}

async function check(failure) {
  const id = '12345678-1234-1234-1234-123456789abc'
  const calls = []
  const fake = (command, subject, ...extra) => {
    calls.push(command)
    if (command === 'list') return JSON.stringify({ runtimes: [runtime], devicetypes: [tablet, phone] })
    if (command === 'create') {
      assert.deepEqual(extra, [phone.identifier, runtime.identifier])
      return id
    }
    assert.equal(subject, id)
    if (command === failure) throw Error('simulated')
    if (command === 'launch') return 'org.goldledger.online.native.ios: 42'
  }
  const tests = device => {
    const args = testArguments(device, 'DerivedData')
    assert.ok(args.includes('platform=iOS Simulator,id=' + id))
    assert.ok(args.includes('GOLD_SERVICE_ORIGIN='))
    assert.ok(args.includes('-only-testing:GoldLedgerOnlineUITests/LoginTests'))
    fake('uitests', device)
  }
  const perform = () => verify('GoldLedgerOnline.app', fake, async () => {}, pid => assert.equal(pid, 42), tests)
  if (failure) await assert.rejects(perform, /simulated/)
  else {
    await perform()
    assert.ok(calls.includes('terminate'))
    assert.ok(calls.includes('uitests'))
  }
  assert.deepEqual(calls.slice(-2), ['shutdown', 'delete'])
}

async function run() {
  for (const code of [0,1]) {
    const result = spawnSync('/bin/bash', ['-c',
      'source Scripts/ios-tools.sh; run_ios_step "隔离编译" "$@"', '--',
      process.execPath, '-e',
      'console.log("build-output"); console.error("build-diagnostics"); process.exit(' + code + ')'
    ], {encoding:'utf8', cwd:resolve(__dirname,'..')})
    assert.equal(result.status, code)
    assert.equal(result.stdout, '')
    if (code) assert.match(result.stderr, /隔离编译/)
    else assert.equal(result.stderr, '')
    assert.doesNotMatch(result.stderr, /build-output|build-diagnostics/)
  }
  console.log('通过 · iOS 构建输出控制和失败状态，使用合成诊断文本')
  assert.equal(runtimeFor([{ ...runtime, isAvailable: false }]), undefined)
  assert.equal(typeFor([tablet, phone], runtime), phone)
  assert.equal(typeFor([tablet, phone], runtime, tablet.identifier), tablet)
  assert.equal(typeFor([phone], runtime, 'other'), undefined)
  for (const failure of [null, 'bootstatus', 'install', 'launch', 'terminate', 'uitests']) await check(failure)
  console.log('通过 · 临时设备脚本的选择与异常清理逻辑，仅使用模拟命令')
}

run().catch(() => { console.error('临时模拟器脚本检查失败。'); process.exitCode = 1 })
