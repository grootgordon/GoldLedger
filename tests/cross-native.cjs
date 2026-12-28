// Called by the Apple test build on a host with an isolated Android emulator and .NET.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { resolve, join } = require('node:path')
const { test } = require('node:test')
const { tenant } = require('./tenant.cjs')

const root = resolve(__dirname, '..')
const windows = join(root, 'native/windows/Checks/bin/Release/net10.0/GoldLedger.Checks.dll')

async function client(command, args, expected, input, env = {}, signal) {
  const child = spawn(command, args, {
    cwd: root, signal, timeout: 180000, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, ...env }
  })
  const result = new Promise(done => {
    child.on('error', () => {}) // spawn failures and cancellation are followed by close
    child.once('close', done)
  })
  let output = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-4096) })
  child.stdin.on('error', () => {})
  child.stdin.end(input ? JSON.stringify(input) : '')
  const status = await result
  if (signal?.aborted) throw Error('已停止另一个等待中的客户端')
  if (status !== 0 || !output.split(/\r?\n/).includes(expected)) {
    // Never echo stack traces, the activity tree or the temporary access data.
    const line = output.match(/\b(?:DeviceTest\.java:|Integration\.swift #)\d{1,5}\b/)?.[0]
    throw Error('缺少通过标记 ' + expected + (line ? ' · ' + line : ''))
  }
}

// A separate viewer joins before the first card is created. Keep the real
// homepage in the foreground, with no reload or explicit refresh.
async function observe(browser, lab, token) {
  const page = await browser.newPage({viewport:{width:360,height:720},locale:'zh-CN'})
  let errors=0
  page.on('pageerror',()=>errors++)
  page.on('dialog',async dialog=>{errors++;await dialog.dismiss()})
  page.setDefaultTimeout(12000)
  await page.goto(lab.origin())
  const {code}=await lab.api('invitations',token,{username:'测试查账端',role:'viewer',renew:false})
  await page.locator('[name=code]').fill(code)
  await page.getByRole('button',{name:'加入账本',exact:true}).click()
  await page.getByRole('heading',{name:'首页',exact:true,level:1}).waitFor()
  await page.getByText('0.000 克',{exact:true}).waitFor()
  const amounts = page.locator('.stat .number')
  assert.deepEqual(await amounts.allTextContents(),['0.00 元','0.00 元'])
  await page.evaluate(()=>{
    const states = new Set()
    const observer=new MutationObserver(()=>{
      const net=document.querySelector('.hero .total')?.textContent
      const values=Array.from(document.querySelectorAll('.stat .number'),n=>n.textContent)
      if(net&&values.length===2)states.add([net,...values].join(' / '))
    })
    observer.observe(document.body,{childList:true,subtree:true,characterData:true})
    window.observedCount=()=>states.size
  })
  return async ()=>{
    await page.getByText('11.120 克',{exact:true}).first().waitFor()
    await page.locator('.stat').filter({hasText:'待付'}).getByText('2,400.00 元',{exact:true}).waitFor()
    assert.deepEqual(await amounts.allTextContents(),['300.00 元','2,400.00 元'])
    assert.equal(await page.getByRole('button',{name:/记一笔|审批|审核与复核/}).count(),0)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    assert.equal(errors,0)
    const count=await page.evaluate(()=>window.observedCount())
    assert.ok(count>1)
    return count
  }
}

test('Android 原生界面、Windows 核心与 Swift 共享同一测试账本', async t => {
  const env = process.env
  assert.ok(process.platform === 'darwin' && process.argv.length === 3 &&
    env.GOLD_ANDROID_TEST === '1' && /^emulator-\d+$/.test(env.GOLD_ANDROID_EMULATOR) &&
    env.GOLD_PG_TEST === '1' && env.PGHOST && env.PGUSER && env.PGDATABASE &&
    !env.GOLD_ANDROID_RELAY_PORT && !env.PGOPTIONS && !env.GOLD_DATABASE_URL && !env.GOLD_MIGRATION_URL,
    '需要回环地址、专用 Android 模拟器和隔离 PostgreSQL')
  const swift = resolve(process.argv[2])
  process.chdir(root)
  await fs.access(swift, fs.constants.X_OK)
  await fs.access(windows)
  const lab = await tenant(t)
  const { username, password, token, operator } = await lab.account()
  const origin = lab.origin()
  const invite = async username => {
    const { code } = await lab.api('invitations', token, { username, role: 'editor', renew: false })
    return { origin, code }
  }
  const desktop = await invite('测试电脑')
  const apple = await invite('测试移动端')
  const folder = await fs.mkdtemp(join(tmpdir(), 'gl-native-'))
  const file = join(folder, 'fixture.json')
  let browser,checkObserver
  try {
    if(env.GOLD_CROSS_BROWSER==='1'){
      try{
        browser=await require('playwright-core').chromium.launch({channel:'chrome',headless:true})
        checkObserver=await observe(browser,lab,token)
      }catch{throw Error('只读浏览器未能以独立身份加入空账本')}
    }
    await fs.writeFile(file, JSON.stringify({ origin, username, password }), { flag: 'wx', mode: 0o600 })
    const peers = new AbortController()
    const onFailure = error => { peers.abort(); throw error }
    const results = await Promise.allSettled([
      client('bash', ['native/android/test-device.sh', '--built'], 'Android isolated test passed', null,
        { GOLD_ANDROID_CASE: 'crossNative', GOLD_ANDROID_FIXTURE: file }).catch(onFailure),
      client('dotnet', [windows, '--cross-native'], 'Windows core cross-native passed', desktop,
        {}, peers.signal).catch(onFailure),
      client(swift, ['--cross-native'], 'Swift cross-native passed', apple, {}, peers.signal).catch(onFailure)
    ])
    const failures = results.filter(r => r.status === 'rejected')
    if (failures.length) throw Error(failures.map(r => r.reason.message).join(' · '))
    if(checkObserver){
      try{t.diagnostic('只读端无手工刷新，观测到 '+await checkObserver()+' 组不同的重量与应收应付')}
      catch{throw Error('只读浏览器的跨端汇总或权限核对失败')}
    }
  } finally {
    try{await browser?.close()}finally{await fs.rm(folder, { recursive: true, force: true })}
  }
  const { verifyLedger, checkReferences } = require('../dist/server/db/verify.js')
  const { versions } = require('../dist/server/db/history.js')
  await checkReferences(lab.admin, lab.schema)
  assert.deepEqual(await verifyLedger(lab.admin, lab.schema, versions.length), { revision: 9, entries: 3 })
  const { rows } = await lab.admin.query('SELECT operator_id FROM ledger_events ORDER BY revision')
  const writers = rows.map(row => row.operator_id)
  assert.equal(new Set(writers).size, 3)
  assert.deepEqual(writers, [operator, operator, operator, writers[3], operator, writers[5], operator, writers[5], writers[3]])
  assert.equal((await lab.admin.query('SELECT 1 FROM operation_receipts')).rowCount, 9)
  assert.deepEqual((await lab.admin.query('SELECT balances FROM company_book')).rows, [{ balances: [4000, 7120] }])
  const decisions = await lab.admin.query(
    'SELECT action,actor_id,member_id FROM posting_events ORDER BY id')
  assert.deepEqual(decisions.rows.map(d=>[d.action,d.actor_id,d.member_id]),[
    ['policy',operator,writers[3]],['policy',operator,writers[5]],
    ['review',operator,writers[5]],['approve',operator,writers[3]]
  ])
  const tracked=await lab.admin.query(
    "SELECT state,received_revision,revision FROM posting_documents WHERE mode<>'direct' ORDER BY id")
  assert.deepEqual(tracked.rows,[
    {state:'approved',received_revision:7,revision:9},
    {state:'reviewed',received_revision:7,revision:8}
  ])
  t.diagnostic('三种方式跨端核对通过，3 张原单，9 条变动和 9 张回执，4 次设置和处理')
})
