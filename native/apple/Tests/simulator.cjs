// Only touch a simulator created for this run. Do not boot, erase or inspect
// any existing simulator. Keep device names, paths and process IDs out of logs.
const { execFileSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { resolve } = require('node:path')
const { existsSync } = require('node:fs')

const identifier = 'org.goldledger.online.native.ios'
function simctl(...args) {
  return execFileSync('xcrun', ['simctl', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 180000
  }).trim()
}

function runtimeFor(runtimes, selected) {
  const choices = runtimes.filter(item =>
    item.isAvailable && /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-/.test(item.identifier) &&
    (!selected || item.identifier === selected) && Number.parseInt(item.version, 10) >= 15)
  choices.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))
  return choices[0]
}

function typeFor(types, runtime, selected) {
  const supported = runtime.supportedDeviceTypes?.map(it => it.identifier) || []
  const choices = types.filter(item =>
    /^com\.apple\.CoreSimulator\.SimDeviceType\.(iPhone|iPad)/.test(item.identifier) &&
    (!supported.length || supported.includes(item.identifier)))
  if (selected) return choices.find(item => item.identifier === selected)
  const phones = choices.filter(item => item.identifier.includes('.iPhone'))
  return phones.find(item => item.name === 'iPhone SE (3rd generation)') || phones[0]
}

function testArguments(device, work, project = 'GoldLedgerOnline.xcodeproj') {
  return [
    '-quiet', '-project', project, '-scheme', 'GoldLedgerOnline',
    '-configuration', 'Debug', '-destination', 'platform=iOS Simulator,id=' + device,
    '-parallel-testing-enabled', 'NO', '-derivedDataPath', work,
    '-only-testing:GoldLedgerOnlineUITests/LoginTests', 'GOLD_SERVICE_ORIGIN=', 'test'
  ]
}

async function verify(app, call = simctl, pause = wait, alive = pid => process.kill(pid, 0), tests) {
  const runtime = runtimeFor(JSON.parse(call('list', 'runtimes', '--json')).runtimes, process.env.GOLD_IOS_RUNTIME)
  if (!runtime) throw Error('runtime')
  const type = typeFor(JSON.parse(call('list', 'devicetypes', '--json')).devicetypes, runtime, process.env.GOLD_IOS_DEVICE)
  if (!type) throw Error('device')
  const name = 'GoldLedger-Test-' + randomBytes(8).toString('hex')
  const device = call('create', name, type.identifier, runtime.identifier)
  if (!/^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/.test(device)) throw Error('create')
  try {
    call('bootstatus', device, '-b')
    call('install', device, app)
    const result = call('launch', device, identifier)
    const pid = Number(result.slice(identifier.length + 2))
    if (!result.startsWith(identifier + ': ') || !Number.isSafeInteger(pid) || pid < 2) throw Error('launch')
    await pause(4000)
    alive(pid)
    call('terminate', device, identifier)
    if (tests) await tests(device)
  } finally {
    try { call('shutdown', device) } catch {}
    call('delete', device)
  }
}

async function run() {
  const app = resolve(process.argv[2])
  if (!existsSync(resolve(app, 'GoldLedgerOnline'))) throw Error('binary')
  const directory = process.argv[3]
  const tests = directory ? device => {
    execFileSync('xcodebuild', testArguments(device, resolve(directory), process.argv[4]), {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 600000, maxBuffer: 8 * 1024 * 1024
    })
  } : undefined
  await verify(app, simctl, wait, undefined, tests)
  console.log('通过 · 全新 iOS 模拟器安装、启动后进程存活与清理')
  if (tests) console.log('通过 · iOS 原生登录与 200% 横屏 XCUITest')
}

if (require.main === module) {
  run().catch(() => {
    console.error('iOS 模拟器验收未通过，请核对 SDK、运行时、机型、签名、UI 测试和设备清理状态。')
    process.exitCode = 1
  })
} else module.exports = { verify, typeFor, runtimeFor, testArguments }
