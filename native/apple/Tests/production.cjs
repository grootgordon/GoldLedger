// Both HTTPS origins, certificates, login credentials and PostgreSQL databases
// belong to this invocation. Only the synthetic CA certificate reaches Swift.
const {execFileSync, spawn} = require('node:child_process')
const {randomBytes, X509Certificate} = require('node:crypto')
const {once} = require('node:events')
const {mkdtemp, readFile, rm, writeFile} = require('node:fs/promises')
const {request} = require('node:http')
const {createServer} = require('node:https')
const {tmpdir} = require('node:os')
const {join, resolve} = require('node:path')
const {cluster, deployTarget, runtimeTarget} = require('../../../tests/cluster.cjs')
const {config, production, send} = require('../../../tests/http-fixture.cjs')

let phase = '隔离集群'
let activeClient, interrupted = false
const loopback = '127.0.0.1'
const cleanup = []
const lifecycle = {after: fn => cleanup.push(fn)}

function ensureRunning() {
  if (interrupted) throw Error()
}

function stop() {
  interrupted = true
  if (activeClient && activeClient.exitCode === null && activeClient.signalCode === null) {
    activeClient.kill('SIGTERM')
  }
}

async function authority() {
  phase = '一次性测试证书'
  const cwd = await mkdtemp(join(tmpdir(), 'gl-apple-tls-'))
  lifecycle.after(() => rm(cwd, {recursive:true, force:true}))
  const openssl = (...args) => execFileSync('/usr/bin/openssl', args, {
    cwd, stdio: ['ignore','pipe','pipe'], timeout: 30000
  })
  const options = [
    '[req]', 'prompt = no', 'distinguished_name = subject',
    '[subject]', 'CN = GoldLedger Local Test',
    '[authority]', 'basicConstraints = critical,CA:TRUE,pathlen:0', 'keyUsage = critical,keyCertSign,cRLSign',
    'subjectKeyIdentifier = hash',
    '[server]', 'basicConstraints = critical,CA:FALSE', 'keyUsage = critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage = serverAuth', 'subjectAltName = IP:127.0.0.1', 'authorityKeyIdentifier = keyid,issuer'
  ].join('\n')
  await writeFile(join(cwd, 'test.conf'), options + '\n', {mode: 0o600, flag: 'wx'})
  openssl('req', '-config', 'test.conf', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
          '-days', '1', '-extensions', 'authority', '-keyout', 'test-ca.key', '-out', 'test-ca.crt')
  openssl('req', '-config', 'test.conf', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256',
          '-subj', '/CN=127.0.0.1', '-keyout', 'site.key', '-out', 'site.req')
  openssl('x509', '-req', '-in', 'site.req', '-CA', 'test-ca.crt', '-CAkey', 'test-ca.key', '-set_serial', '1',
          '-days', '1', '-sha256', '-extfile', 'test.conf', '-extensions', 'server', '-out', 'site.crt')
  const root = new X509Certificate(await readFile(join(cwd, 'test-ca.crt'))).raw.toString('base64')
  const tls = {minVersion: 'TLSv1.2', key: await readFile(join(cwd, 'site.key')), cert: await readFile(join(cwd, 'site.crt'))}
  await rm(cwd, {recursive:true})
  return {root, tls}
}

// Keep this failure injection outside the application and production service.
// The first site drops a committed response, then delays one more request
// until the client has explicitly resolved it and a replay was rate-limited.
function disruptions(env) {
  let attempt = 0, receipts = 0, dropped = 0, blocked = 0, delayed = 0, redirects = 0
  let held, destination
  return {
    redirectTo(origin) { destination = origin },
    before(incoming, outgoing) {
      if (incoming.url === '/api/revision' && destination && !redirects) {
        redirects++
        outgoing.writeHead(307, {location:destination + '/api/redirected'})
        outgoing.end()
        return true
      }
      if (incoming.url !== '/api/ledger' || incoming.method !== 'POST' || ++attempt < 4) return false
      const chunks = []
      incoming.on('error', () => outgoing.destroy())
      incoming.on('data', bytes => chunks.push(bytes))
      incoming.on('end', () => {
        const body = Buffer.concat(chunks)
        const token = incoming.headers.authorization.slice('Bearer '.length)
        if (!held) {
          held = {body, token}
          outgoing.writeHead(503)
        } else {
          if (held.body.equals(body) && held.token === token) blocked++
          outgoing.writeHead(429)
        }
        outgoing.end()
      })
      return true
    },
    after(incoming, outgoing, result) {
      if (incoming.url === '/api/ledger' && attempt === 2 && result.statusCode === 200) {
        dropped++
        result.on('end', () => outgoing.destroy())
        result.resume()
        return true
      }
      if (incoming.url.startsWith('/api/operations/') && incoming.method === 'GET') receipts++
      if (!held || !incoming.url.endsWith('/resolve') || result.statusCode !== 200) return false
      const request = held
      held = undefined
      send(env, '/api/ledger', {...request, raw:true}).then(late => {
        if (late.status === 409) delayed++
        outgoing.writeHead(result.statusCode, result.headers)
        result.pipe(outgoing)
      }).catch(() => { result.resume(); outgoing.destroy() })
      return true
    },
    check() {
      if (held || attempt !== 5 || receipts !== 4 || dropped !== 1 || blocked !== 1 ||
          delayed !== 1 || redirects !== 1) throw Error()
    }
  }
}

async function site(lab, tls, username, seen, disrupt = false) {
  ensureRunning()
  phase = '隔离库与受限运行身份'
  const target = await lab.fresh()
  await deployTarget(target, 'init')
  await runtimeTarget(target, 'grant')
  await runtimeTarget(target, 'check')
  ensureRunning()
  const {env, admin} = await config(lifecycle, target)
  const faults = disrupt ? disruptions(env) : undefined
  const counts = {login:0, write:0, logout:0, rejected:0, invalid:0, large:0, binary:0}
  const proxy = createServer(tls, (incoming, outgoing) => {
    const {host, authorization} = incoming.headers
    const login = incoming.url === '/api/login'
    const post = incoming.method === 'POST'
    if (host !== new URL(env.GOLD_PUBLIC_ORIGIN).host || !incoming.url.startsWith('/api/') ||
        incoming.headers.cookie || incoming.headers.origin ||
        (post && incoming.headers['content-type'] !== 'application/json') ||
        (login ? authorization !== undefined : !/^Bearer [a-f0-9]{64}$/.test(authorization || '')) ||
        (authorization && seen.has(authorization) && seen.get(authorization) !== host)) {
      counts.invalid++
      outgoing.writeHead(400)
      outgoing.end()
      return
    }
    if (authorization) seen.set(authorization, host)
    if (faults?.before(incoming, outgoing)) return
    const headers = {...incoming.headers, 'x-forwarded-host':host, 'x-forwarded-proto':'https',
                     'x-forwarded-for':loopback, connection:'close'}
    const upstream = request({host:loopback, port:env.PORT, path:incoming.url, headers,
                              method:incoming.method, agent:false}, result => {
      if (post && result.statusCode === 200) {
        if (login) counts.login++
        if (incoming.url === '/api/ledger') {
          counts.write++
          if (Number(incoming.headers['content-length']) > 1024 * 1024) counts.large++
        }
        if (incoming.url === '/api/logout') counts.logout++
      } else if (result.statusCode === 401) counts.rejected++
      else if (result.statusCode === 200 && incoming.url.endsWith('/bytes')) counts.binary++
      result.on('error', () => outgoing.destroy())
      // The service has already sent the original. Close just this test
      // session before delivering those bytes to the second viewer.
      if (disrupt && incoming.url.endsWith('/bytes') && counts.binary === 3) {
        const token = authorization.slice('Bearer '.length)
        send(env, '/api/logout', {token, body:{}}).then(answer => {
          if (answer.status !== 200) throw Error()
          outgoing.writeHead(result.statusCode, result.headers)
          result.pipe(outgoing)
        }).catch(() => { result.resume(); outgoing.destroy() })
        return
      }
      if (faults?.after(incoming, outgoing, result)) return
      outgoing.writeHead(result.statusCode, result.headers)
      result.pipe(outgoing)
    })
    upstream.on('error', () => outgoing.destroy())
    incoming.on('error', () => upstream.destroy())
    incoming.pipe(upstream)
  })
  proxy.listen(0, loopback)
  await once(proxy, 'listening')
  lifecycle.after(() => new Promise(done => { proxy.close(done); proxy.closeAllConnections() }))
  const origin = env.GOLD_PUBLIC_ORIGIN = 'https://' + loopback + ':' + proxy.address().port
  env.GOLD_BIND = env.GOLD_TRUSTED_PROXY = loopback
  env.GOLD_ADMIN_ORIGIN = 'http://' + loopback + ':' + env.GOLD_ADMIN_PORT
  phase = '生产入口与测试用户'
  const service = await production(env)
  lifecycle.after(() => service.stop())
  const password = randomBytes(24).toString('hex')
  const create = await send(env, '/api/admin/operators', {
    admin:true, token:admin, body:{username, password, role:'owner'}
  })
  if (create.status !== 200) throw Error()
  return {input:{origin, username, password}, counts, faults, check:() => {
    faults?.check()
    const tokens = Array.from(seen.keys(), key => key.slice('Bearer '.length))
    if (service.leaked([password, admin, ...tokens])) throw Error()
  }}
}

async function run() {
  const executable = resolve(process.argv[2])
  process.chdir(resolve(__dirname, '../../..'))
  const lab = await cluster(lifecycle)
  ensureRunning()
  const {root, tls} = await authority()
  const seen = new Map()
  const a = await site(lab, tls, '测试甲', seen, true)
  const b = await site(lab, tls, '测试乙', seen)
  a.faults.redirectTo(b.input.origin)
  ensureRunning()
  phase = 'Swift HTTPS 实际请求'
  activeClient = spawn(executable, ['--production'], {
    stdio: ['pipe','inherit','inherit'], env: {PATH:process.env.PATH, LANG:'zh_CN.UTF-8'}, timeout:120000
  })
  const done = once(activeClient, 'close')
  try {
    activeClient.stdin.on('error', stop)
    activeClient.stdin.end(JSON.stringify({first:a.input, second:b.input, root}))
    const [exit] = await done
    if (exit !== 0 || interrupted) throw Error()
  } finally {
    activeClient = undefined
  }
  phase = '生产代理请求头、令牌隔离与退出'
  if (seen.size !== 3) throw Error()
  for (const site of [a,b]) {
    const {login,write,logout,rejected,invalid,large,binary} = site.counts
    if (login !== (site === a ? 2 : 1) || write !== (site === a ? 3 : 1) || logout !== 1 || rejected !== login || invalid) throw Error()
    if (large !== (site === a ? 1 : 0) || binary !== large * 3) throw Error()
    site.check()
  }
  console.log('通过 · 双 HTTPS 入口、JSON 与 Bearer 请求头、受限运行身份、写入、跨服务隔离与退出失效')
  console.log('通过 · 断流后查回执、原样重试限流、停止后迟到提交遭拒、禁止跨站重定向')
}

async function main() {
  let failed
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try { await run() } catch { failed = phase }
  for (const finish of cleanup.reverse()) {
    try { await finish() } catch { failed ||= '清理测试服务或隔离数据库' }
  }
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
  if (interrupted) failed ||= '测试被中断'
  if (failed) {
    console.error('Apple 生产入口验收未通过，请核对' + failed + '。')
    process.exitCode = 1
  }
}

main()
