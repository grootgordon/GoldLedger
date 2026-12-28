// Only an explicitly selected test database is eligible. A fresh random schema and
// loopback port are created per run. The generated password is sent to Swift via stdin.
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { resolve } = require('node:path')
const { Client } = require('pg')

async function main() {
  const { GOLD_PG_TEST, PGHOST, PGUSER, PGDATABASE, PGOPTIONS, GOLD_DATABASE_URL, GOLD_MIGRATION_URL } = process.env
  if (GOLD_PG_TEST !== '1' || !PGHOST || !PGUSER || !PGDATABASE || PGOPTIONS || GOLD_DATABASE_URL || GOLD_MIGRATION_URL) {
    console.error('请为隔离测试库显式指定 GOLD_PG_TEST=1、PGHOST、PGUSER 和 PGDATABASE。')
    process.exitCode = 1
    return
  }
  const executable = resolve(process.argv[2])
  process.chdir(resolve(__dirname, '../../..'))
  const { deploy } = require('../../../dist/server/db/deploy.js')
  const { openPilot } = require('../../../dist/server/db/pilot.js')
  const { ledgerServer } = require('../../../server/service.mjs')
  const schema = 'gl_apple_' + randomBytes(16).toString('hex')
  const owner = new Client()
  const adminKey = randomBytes(32).toString('hex')
  let created = false
  let application, server, child, interrupted = false
  const stop = () => {
    interrupted = true
    if (child && child.exitCode == null && child.signalCode == null) child.kill('SIGTERM')
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  await owner.connect()
  try {
    await owner.query('CREATE SCHEMA ' + schema)
    created = true
    await deploy(schema, 'init')
    application = await openPilot({}, schema)
    server = ledgerServer({database: application, adminKey})
    const originals = { binary: 0, legacy: 0, denied: 0 }
    server.on('request', (request, result) => {
      if (!request.url?.startsWith('/api/originals/')) return
      if (!request.url.endsWith('/bytes')) { originals.legacy++; return }
      result.once('finish', () => {
        if (result.statusCode === 403) originals.denied++
        if (result.statusCode === 200) originals.binary++
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    const login = {username: '原生测试甲', password: randomBytes(24).toString('hex')}
    const response = await fetch(origin + '/api/admin/operators', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + adminKey},
      body: JSON.stringify({...login, role: 'owner'})
    })
    if (response.status !== 200 || interrupted) throw Error('setup')
    await response.arrayBuffer()
    const args = process.argv.includes('--measure') ? ['--postgres', '--measure'] : ['--postgres']
    child = spawn(executable, args, {
      stdio: ['pipe', 'inherit', 'inherit'], timeout: 180000,
      env: {PATH: process.env.PATH, LANG: 'zh_CN.UTF-8'}
    })
    child.stdin.on('error', stop)
    child.stdin.end(JSON.stringify({...login, origin}))
    const [exit] = await once(child, 'exit')
    if (exit !== 0 || interrupted) throw Error('client')
    if (originals.legacy || originals.binary < 3 || !originals.denied) throw Error('binary originals')
    console.log('通过 · 新服务原图按需直读二进制，受限身份被拒后未请求旧路径')
    await deploy(schema, 'check')
  } finally {
    if (server?.listening) await new Promise(done => server.close(done))
    else if (application) await application.close()
    try {
      if (created) await owner.query('DROP SCHEMA ' + schema + ' CASCADE')
    } finally { await owner.end() }
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

main().catch(() => {
  console.error('Apple 联调中止，请核对测试环境、服务端构建和测试断言。')
  process.exitCode = 1
})
