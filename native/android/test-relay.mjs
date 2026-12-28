// Local, test-only transport faults. Only the chosen emulator and an isolated loopback fixture are supported.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const fixture = JSON.parse(await readFile(process.env.GOLD_ANDROID_FIXTURE, 'utf8'))
if (process.env.GOLD_ANDROID_TEST !== '1' || !/^emulator-[0-9]+$/.test(process.env.GOLD_ANDROID_EMULATOR ?? '') ||
    !/^http:\/\/127[.]0[.]0[.]1:[1-9][0-9]{1,4}$/.test(fixture.origin)) {
  throw Error('Require a dedicated emulator and a loopback fixture.')
}

const pass = /^\/api\/(?:login|logout|join|invitations|devices(?:\/revoke)?|revision|search|report|export|ledger(?:\/summary)?|operations\/[0-9a-f]{32}(?:\/resolve)?)$/
const photo = /^\/api\/originals\/[0-9a-f]{32}(?:\/bytes)?$/
const faults = new Set(['normal', 'lost-reply', 'absent', 'in-flight', 'after-commit', 'summary-unavailable', 'stale-session'])
for (const status of [400, 403, 409, 413, 422, 429]) faults.add('retry-' + status)
for (const mode of ['damaged', 'expired', 'different-identity', 'slow-login']) faults.add(mode)
for (const mode of ['summary-404', 'no-receipts', 'offline', 'slow-image']) faults.add(mode)
for (const mode of ['slow-search', 'split-export', 'missing-export', 'wrong-version', 'repeated-page']) faults.add(mode)
for (const mode of ['slow-save', 'hold-original', 'hold-save', 'hold-foreground']) faults.add(mode)
for (const mode of ['404', '403', '401', '503', 'truncated', 'type', 'chunked', 'oversize']) {
  faults.add('image-' + mode)
}
let next = 'normal'
let hideReceipt = false
let hold
let ledgerRequests = 0
let refusedDelayed = false
let binaryRequests = 0
let legacyRequests = 0
let delayedBearer
let lateRevoked = false
let searchWaiting = false
let finishedReply = false
let blocked

async function holdResponse(mode) {
  const latch = Promise.withResolvers()
  blocked = {mode, release:latch.resolve}
  const timeout = setTimeout(latch.resolve, 7500)
  try { await latch.promise }
  finally { clearTimeout(timeout); blocked = undefined }
}

async function relay(path, method, authorization, text) {
  const headers = { 'content-type': 'application/json' }
  if (authorization) headers.authorization = authorization
  const upstream = await fetch(fixture.origin + path, {
    method,
    headers,
    body: method === 'POST' ? text : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(9000)
  })
  if (path.endsWith('/bytes') && upstream.status === 200) {
    return { status: 200, mime: upstream.headers.get('content-type'), data: Buffer.from(await upstream.arrayBuffer()) }
  }
  return { status: upstream.status, data: await upstream.text() }
}

const server = createServer(async (request, response) => {
  const send = (status, value = '{}') => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(value)
  }
  try {
    const { method, url } = request
    const image = method === 'GET' && photo.test(url)
    if (!['POST', 'GET'].includes(method) || (!pass.test(url) && !image && url !== '/api/android-fault')) return send(404)
    const chunks = []
    let size = 0
    for await (const c of request) {
      size += c.length
      if (size > 512 * 1024) return send(413)
      chunks.push(c)
    }
    const body = Buffer.concat(chunks)
    if (url === '/api/android-fault') {
      const { mode } = JSON.parse(body)
      if (!faults.has(mode)) return send(400)
      next = mode
      if (mode === 'normal') {
        hideReceipt = false
        blocked?.release()
      }
      return send(200, JSON.stringify({ ledgerRequests, refusedDelayed, binaryRequests, legacyRequests,
        lateReady: Boolean(delayedBearer), lateRevoked, searchWaiting, finishedReply, held: blocked?.mode }))
    }
    if (image && url.endsWith('/bytes')) {
      binaryRequests++
      if (/^image-[45]\d\d$/.test(next)) return send(Number(next.slice(6)))
    } else if (image) legacyRequests++
    if (next === 'offline') return send(503)
    if (next === 'stale-session' && url === '/api/revision') return send(401)
    if (next === 'summary-unavailable' && url === '/api/ledger/summary') return send(503)
    if (next === 'summary-404' && url === '/api/ledger/summary') return send(404)
    const write = method === 'POST' && url === '/api/ledger'
    if (write) {
      ledgerRequests++
      if (next.startsWith('retry-')) {
        const code = Number(next.slice(6))
        next = 'normal'
        return send(code)
      }
      if (next === 'absent' || next === 'in-flight') {
        if (next === 'in-flight') hold = [url, method, request.headers.authorization, body]
        next = 'normal'
        return send(503)
      }
    }
    if (hideReceipt && method === 'GET' && url.startsWith('/api/operations/')) {
      hideReceipt = false
      return send(404)
    }
    const reply = await relay(url, method, request.headers.authorization, body)
    if (next === 'hold-foreground' && url === '/api/ledger/summary' && reply.status === 200) await holdResponse(next)
    if (write && next === 'hold-save' && reply.status === 200) {
      await holdResponse(next)
      response.destroy()
      return
    }
    if (image && url.endsWith('/bytes') && next === 'hold-original' && reply.status === 200)
      await holdResponse(next)
    if (write && next === 'slow-save' && reply.status === 200) {
      // Keep the socket active while delaying the complete acknowledgement.
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.write(reply.data.slice(0, 1))
      await new Promise(done => setTimeout(done, 9300))
      response.write(reply.data.slice(1, 2))
      await new Promise(done => setTimeout(done, 9300))
      response.end(reply.data.slice(2))
      finishedReply = true
      return
    }
    if (url === '/api/search' && next === 'slow-search' && reply.status === 200) {
      searchWaiting = true
      await new Promise(done => setTimeout(done, 2300))
      searchWaiting = false
    }
    if (url === '/api/export' && reply.status === 200 &&
        ['split-export', 'missing-export', 'wrong-version', 'repeated-page'].includes(next)) {
      const page = JSON.parse(reply.data)
      if (JSON.parse(body).before === undefined) {
        page.csv = page.csv.split('\r\n').slice(0, -2).join('\r\n') + '\r\n'
        if (next !== 'missing-export') page.before = 1
      } else if (next === 'wrong-version') page.revision++
      else if (next === 'repeated-page') page.before = 1
      return send(200, JSON.stringify(page))
    }
    if (image && url.endsWith('/bytes') && reply.status === 200) {
      if (next === 'slow-image') await new Promise(done => setTimeout(done, 1700))
      const bytes = next === 'image-truncated' ? reply.data.subarray(0, -12) : reply.data
      const headers = { 'content-type': next === 'image-type' ? 'text/plain' : reply.mime, 'cache-control': 'no-store' }
      if (next !== 'image-chunked') headers['content-length'] = next === 'image-oversize' ? 10485761 : bytes.length
      response.writeHead(200, headers)
      response.end(bytes)
      return
    }
    if (next === 'slow-login' && url === '/api/login' && reply.status === 200) {
      delayedBearer = 'Bearer ' + JSON.parse(reply.data).token
      await new Promise(done => setTimeout(done, 2400))
    }
    if (url === '/api/logout' && delayedBearer && request.headers.authorization === delayedBearer && reply.status === 200) {
      delayedBearer = undefined
      lateRevoked = true
    }
    if (next === 'different-identity' && url === '/api/ledger/summary' && reply.status === 200) {
      const changed = JSON.parse(reply.data)
      changed.username = '另一台测试设备'
      changed.role = 'viewer'
      changed.paired = true
      return send(200, JSON.stringify(changed))
    }
    if (next === 'no-receipts' && url === '/api/ledger/summary' && reply.status === 200) {
      const changed = JSON.parse(reply.data)
      delete changed.receipts
      return send(200, JSON.stringify(changed))
    }
    if (next === 'damaged' && reply.status === 200) {
      if (write) {
        const changed = JSON.parse(reply.data)
        changed.balances = []
        return send(200, JSON.stringify(changed))
      }
      if (method === 'GET' && url.startsWith('/api/operations/')) {
        const changed = JSON.parse(reply.data)
        changed.revision++
        return send(200, JSON.stringify(changed))
      }
    }
    if (next === 'expired' && reply.status === 200) {
      if (write) {
        response.destroy()
        return
      }
      if (method === 'GET' && url.startsWith('/api/operations/')) return send(410)
    }
    if (write && (next === 'lost-reply' || next === 'after-commit') && reply.status === 200) {
      hideReceipt = next === 'after-commit'
      next = 'normal'
      response.destroy()
      return
    }
    if (url.endsWith('/resolve') && hold && reply.status === 200) {
      const late = hold
      hold = null
      refusedDelayed = (await relay(...late)).status === 409
    }
    send(reply.status, reply.data)
  } catch { send(502) }
})

server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const run = spawn('bash', [fileURLToPath(new URL('test-device.sh', import.meta.url)), ...process.argv.slice(2)], {
    stdio: 'inherit', env: { ...process.env,
      GOLD_ANDROID_CASE: ['imageTransport', 'imageDraft', 'queryRecovery', 'slowSave', 'revokedContent', 'restoreCancel', 'foregroundGate']
        .includes(process.env.GOLD_ANDROID_CASE)
        ? process.env.GOLD_ANDROID_CASE : 'uncertain',
      GOLD_ANDROID_RELAY_PORT: String(server.address().port) }
  })
  const [code] = await once(run, 'exit')
  process.exitCode = code || (code === 0 ? 0 : 1)
} finally {
  server.closeAllConnections()
  server.close()
}
