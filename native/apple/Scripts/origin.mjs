import { serviceOrigin } from '../../../src/remote.mjs'
try {
  const raw = process.env.GOLD_SERVICE_ORIGIN
  if (!/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(raw)) throw Error()
  const publicOrigin = serviceOrigin(raw)
  const host = new URL(publicOrigin).hostname
  if (host.length > 253 || host.split('.').some(part => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) throw Error()
  process.stdout.write(publicOrigin)
} catch {
  console.error('账本地址必须是 HTTPS 站点根地址')
  process.exitCode = 1
}
