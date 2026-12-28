import { createServer,type IncomingMessage,type ServerResponse,type Server } from 'node:http'
import { createHash,timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import type { GatewayConfig } from './config.mts'
import { observe,type Database } from './monitor.mts'

type Handler=(req:IncomingMessage,res:ServerResponse)=>Promise<unknown>
const adminPath=/^\/(?:admin(?:\.(?:js|css|html))?$|api\/admin(?:\/|$))/
const mandatory=['host','authorization','content-type','content-length','origin',
  'x-forwarded-for','x-forwarded-host','x-forwarded-proto','goldledger-revision','goldledger-return','goldledger-work']
const digest=(s:string)=>createHash('sha256').update(s).digest()
const health=(url:string)=>url==='/livez'||url==='/readyz'
function fail(status:number):never {throw Object.assign(Error('request rejected'),{status})}

function secureHeaders(res:ServerResponse){
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('X-Frame-Options','DENY')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('Cross-Origin-Opener-Policy','same-origin')
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()')
  res.setHeader('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
}

function respond(res:ServerResponse,status:number,body='',type='text/plain; charset=utf-8'){
  if(res.destroyed||res.writableEnded)return
  if(res.headersSent){res.destroy();return}
  if(status===429)res.setHeader('Retry-After','60')
  if(status===503)res.setHeader('Retry-After','3')
  if(!res.req.complete){
    res.setHeader('Connection','close')
    res.req.resume()
  }
  res.writeHead(status,{'Content-Type':type})
  res.end(body)
}

function admission(){
  type Window={end:number,count:number}
  const buckets=new Map<string,Window>()
  let next=0
  return (address:string,url:string,method:string)=>{
    const now=Date.now()
    if(now>=next){
      for(const [k,v] of buckets)if(v.end<=now)buckets.delete(k)
      next=now+10000
    }
    const login=['/api/login','/api/join','/api/password'].includes(url)
    const management=url.startsWith('/api/admin/')
    const expensive=method==='GET'&&url==='/api/ledger'
    const key=address+' '+(login?'login':management?'admin':expensive?'history':'other')
    // Large stores can share a single Internet egress. Revision checks, ledger
    // writes and login attempts have independent limits.
    const max=login?60:management?120:expensive?8:12000
    const existing=buckets.get(key)
    if(!existing&&buckets.size>=8192)fail(429)
    const window=existing&&existing.end>now?existing:{end:now+60000,count:0}
    if(++window.count>max)fail(429)
    buckets.set(key,window)
  }
}

function inspect(config:GatewayConfig,req:IncomingMessage,admin:boolean){
  const {method='',url='',headers:h}=req
  const remote=req.socket.remoteAddress
  const external=admin?config.admin:config.web
  const direct=admin&&external.protocol==='http:'&&config.bind==='127.0.0.1'
  for(const header of mandatory)if((req.headersDistinct[header]?.length??0)>1)fail(400)
  if(method!=='GET'&&method!=='POST')fail(405)
  if(!/^\/[A-Za-z0-9._/-]*$/.test(url)||url.length>256||url.includes('//')||url.includes('..'))fail(404)
  if(method==='GET'&&(h['transfer-encoding']||Number(h['content-length']??0)!==0))fail(400)
  // Only a direct loopback request from inside this service may bypass the
  // proxy for a bare health probe. There are no administrative data here.
  if(health(url)&&method==='GET'&&remote==='127.0.0.1'&&!h.origin&&!h['x-forwarded-for']&&
      h.host==='127.0.0.1:'+(admin?config.adminPort:config.port))return remote
  if(remote!==config.proxy||h.host!==external.host)fail(403)
  let source=remote
  if(direct){
    if(h['x-forwarded-proto']||h['x-forwarded-for']||h['x-forwarded-host'])fail(403)
  }else{
    const forwarded=h['x-forwarded-for']
    if(h['x-forwarded-proto']!==external.protocol.slice(0,-1)||h['x-forwarded-host']!==external.host||
       typeof forwarded!=='string'||!isIP(forwarded))fail(403)
    source=forwarded
  }
  if(h.origin!==undefined&&h.origin!==external.origin)fail(403)
  if(h['sec-fetch-site']&&!['same-origin','none'].includes(String(h['sec-fetch-site'])))fail(403)
  const control=adminPath.test(url)||url==='/metrics'
  if(!health(url)&&url!=='/touch.png'&&!(admin&&url==='/')&&admin!==control)fail(404)
  if(method==='POST'){
    if(!url.startsWith('/api/'))fail(405)
    if(!/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(h['content-type']??'')||h['content-encoding'])
      fail(415)
    const max=url==='/api/ledger'?32*1024*1024:4096
    if(Number(h['content-length'])>max)fail(413)
  }
  return source
}

export function createGateway(config:GatewayConfig,db:Database,handle:Handler){
  const monitor=observe(db)
  const metrics=config.metricsKey?digest('Bearer '+config.metricsKey):null
  const admit=admission()
  let draining=false,history=0,originals=0
  const workers=new Set<Promise<void>>()
  async function serve(req:IncomingMessage,res:ServerResponse,admin:boolean){
    secureHeaders(res)
    monitor.record(req,res)
    if(draining)fail(503)
    const ip=inspect(config,req,admin)
    const {method='',url=''}=req
    if((admin?config.admin:config.web).protocol==='https:')
      res.setHeader('Strict-Transport-Security','max-age=31536000')
    if(health(url)){
      if(method!=='GET')fail(405)
      const live=url==='/livez'||await monitor.ready()
      return respond(res,live?200:503,live?'ok\n':'unavailable\n')
    }
    admit(ip,url,method)
    if(admin&&url==='/'){
      res.setHeader('Location','/admin')
      return respond(res,303)
    }
    if(url==='/metrics'){
      if(!metrics)fail(404)
      if(!timingSafeEqual(metrics,digest(req.headers.authorization??'')))fail(401)
      return respond(res,200,await monitor.metrics(),'text/plain; version=0.0.4; charset=utf-8')
    }
    if(workers.size>=96)fail(503)
    const full=method==='GET'&&url==='/api/ledger'
    const image=url.startsWith('/api/originals/')
    if((full&&history>=2)||(image&&originals>=4))fail(429)
    if(full)history++
    if(image)originals++
    try{
      await handle(req,res)
      // end() only queues the remaining bytes. A slow socket can still retain
      // the whole original after the database transaction has been released.
      if((image||full)&&!res.destroyed&&!res.writableFinished)
        await finished(res,{cleanup:true})
    }
    finally{if(full)history--;if(image)originals--}
  }
  function listener(admin:boolean){
    const server=createServer({
      maxHeaderSize:8192,headersTimeout:10000,requestTimeout:60000,
      connectionsCheckingInterval:1500,keepAliveTimeout:5000,requireHostHeader:true
    },(req,res)=>{
      const worker=serve(req,res,admin).catch((error:unknown)=>{
        const status=(error as {status?:number})?.status
        respond(res,status&&Number.isInteger(status)&&status>=400&&status<=599?status:500)
      })
      workers.add(worker)
      void worker.finally(()=>workers.delete(worker))
    })
    server.maxConnections=admin?24:180
    server.maxRequestsPerSocket=500
    server.setTimeout(65000,socket=>socket.destroy())
    server.on('checkContinue',(req,res)=>{
      secureHeaders(res)
      respond(res,417)
    })
    return server
  }
  const web=listener(false),admin=listener(true)
  let closing:Promise<void>|null=null
  const stop=(server:Server)=>new Promise<void>(resolve=>{
    if(!server.listening){resolve();return}
    server.close(()=>resolve())
    server.closeIdleConnections()
  })
  async function shutdown(){
    draining=true
    const grace=setTimeout(()=>{web.closeAllConnections();admin.closeAllConnections()},60000)
    grace.unref()
    try{
      await Promise.all([stop(web),stop(admin)])
      await Promise.allSettled(workers)
    }finally{
      clearTimeout(grace)
      monitor.stop()
      await db.close()
    }
  }
  function close(){return closing??=shutdown()}
  async function listen(){
    try{
      if(!await monitor.ready())throw Error('服务还未就绪')
      admin.listen(config.adminPort,config.bind)
      await once(admin,'listening')
      web.listen(config.port,config.bind)
      await once(web,'listening')
    }catch(error){
      await close()
      throw error
    }
  }
  return {web,admin,listen,close}
}
