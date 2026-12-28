// Test-only notification prototypes. No listeners outside loopback, URL credentials or business payloads.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createServer}=require('node:http')
const {Agent,request}=require('node:https')
const {execFile,spawn}=require('node:child_process')
const {once}=require('node:events')
const {mkdtemp,readFile,writeFile,rm}=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {setTimeout:delay}=require('node:timers/promises')
const {promisify}=require('node:util')
const {WebSocket,WebSocketServer}=require('ws')
const {freePorts}=require('./http-fixture.cjs')
const {tenant,day,id}=require('./tenant.cjs')
const {stats}=require('./load.cjs')

const host='127.0.0.1'
const bearer=/^Bearer [0-9a-f]{64}$/
function relay(lab,site){
  const subscribers=new Set()
  let checks=0
  async function authorize(value){
    if(!bearer.test(value))return
    checks++
    const result=await lab.send('revision',value.slice(7))
    if(result.status===200)return (await result.json()).revision
    await result.body?.cancel()
  }
  function register(auth,write,end,connection){
    const subscriber=async()=>{
      const version=await authorize(auth)
      if(!subscribers.has(subscriber))return
      if(version===undefined){
        subscribers.delete(subscriber)
        end()
        return
      }
      // A delayed hint is never authoritative. The client may see both repeated
      // and out-of-order frames, even after a successful transport handshake.
      write(version)
      write(version)
      write(Math.max(0,version-1))
    }
    subscribers.add(subscriber)
    connection.once('close',()=>subscribers.delete(subscriber))
    return subscriber
  }
  const server=createServer(async(req,res)=>{
    const stop=code=>{res.writeHead(code);res.end()}
    if(req.url!=='/events'||req.method!=='GET'||req.headers.origin!==site)return stop(403)
    const auth=req.headers.authorization
    try{
      if(await authorize(auth)===undefined)return stop(401)
      if(res.destroyed)return
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
      await register(auth,n=>res.write('data: '+n+'\n\n'),()=>res.end(),res)()
    }catch{res.destroy()}
  })
  const wss=new WebSocketServer({noServer:true,maxPayload:128,perMessageDeflate:false})
  server.on('upgrade',(req,socket,head)=>{
    if(req.url!=='/socket'||req.headers.origin!==site){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req,socket,head,ws=>{
      const close=()=>ws.close(1008)
      const timer=setTimeout(close,1800)
      ws.once('close',()=>clearTimeout(timer))
      ws.on('error',()=>ws.terminate())
      ws.once('message',(bytes,binary)=>{
        clearTimeout(timer)
        if(binary)return close()
        const auth=bytes.toString('utf8')
        if(!bearer.test(auth))return close()
        ws.on('message',close)
        const write=n=>{if(ws.readyState===WebSocket.OPEN)ws.send(String(n))}
        register(auth,write,close,ws)().catch(close)
      })
    })
  })
  return {server,count:()=>checks,size:()=>subscribers.size,
    notify:()=>Promise.all([...subscribers].map(subscriber=>subscriber())),
    close:async()=>{
      for(const ws of wss.clients)ws.terminate()
      wss.close()
      if(server.listening){
        server.closeAllConnections()
        await new Promise(resolve=>server.close(resolve))
      }
    }}
}
async function proxy(lab,dir,work){
  const {port}=await freePorts('port')
  const site='https://'+host+':'+port
  const env={PATH:process.env.PATH,HOME:dir,XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir}
  try{
    await promisify(execFile)('openssl',['req','-new','-newkey','rsa:2048','-x509','-nodes','-days','1',
      '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout','local.key','-out','local.pem'],
      {env,cwd:dir,timeout:25000})
  }catch{throw Error('需要可签发回环测试证书的 OpenSSL')}
  const ca=await readFile(join(dir,'local.pem'))
  const agent=new Agent({keepAlive:true,ca,maxSockets:8})
  const stream=relay(lab,site)
  stream.server.listen(0,host)
  await once(stream.server,'listening')
  const target=host+':'+stream.server.address().port
  const upstream=new URL(lab.origin()).host
  const config=['{',' admin off',' auto_https disable_redirects','}',site+' {',' bind '+host,' tls local.pem local.key',' route {',
    ' @signals path /events /socket',' reverse_proxy @signals '+target,
    ' @reads path /api/revision /api/ledger/summary',' reverse_proxy @reads '+upstream,
    ' respond 404',' }','}'].join('\n')
  await writeFile(join(dir,'Caddyfile'),config)
  const edge=spawn('caddy',['run','--config','Caddyfile'],{cwd:dir,env,stdio:['ignore','pipe','pipe']})
  let logs=''
  for(const pipe of [edge.stdout,edge.stderr])pipe.on('data',bytes=>{logs+=bytes})
  const done=new Promise(resolve=>{
    edge.once('error',resolve)
    edge.once('close',resolve)
  })
  function get(path,token,headers={}){
    return new Promise((resolve,reject)=>{
      const req=request(site+path,{agent,headers:{Origin:site,Authorization:'Bearer '+token,...headers}},resolve)
      req.setTimeout(12000,()=>req.destroy())
      req.on('error',e=>reject(Object.assign(Error('临时代理读取失败'),{code:e.code})))
      req.end()
    })
  }
  try{
    const until=Date.now()+15000
    for(;;){
      try{
        const response=await get('/api/revision',id()+id())
        response.resume()
        assert.equal(response.statusCode,401)
        break
      }catch(e){
        if(edge.exitCode!==null||Date.now()>=until||e.code!=='ECONNREFUSED')throw Error('临时 Caddy 未能启动或转发')
        await delay(80)
      }
    }
    await work({site,ca,get,stream})
  }finally{
    agent.destroy()
    await stream.close()
    if(edge.exitCode===null)edge.kill('SIGTERM')
    const timeout=setTimeout(()=>edge.kill('SIGKILL'),5000)
    try{await done}finally{clearTimeout(timeout)}
    assert.ok(!/Bearer |[a-f0-9]{64}/.test(logs),'代理输出不得包含登录材料')
  }
}

const until=async(work,limit=6000)=>{
  let timer
  try{return await Promise.race([work,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('等待本机同步超时')),limit)
  })])}finally{clearTimeout(timer)}
}
async function channel(edge,kind,token,origin=edge.site){
  let closed=false,invalid=false,version=-1,notice=Promise.withResolvers()
  let stop,received=0,ignored=0
  const finish=()=>{
    closed=true
    notice.resolve()
  }
  function input(value){
    const n=Number(value)
    if(!/^(0|[1-9]\d{0,9})$/.test(value)||n>2147483647){invalid=true;finish();return}
    received++
    if(n<=version){ignored++;return}
    version=n
    notice.resolve()
    notice=Promise.withResolvers()
  }
  if(kind==='sse'){
    const res=await edge.get('/events',token,{Origin:origin})
    if(res.statusCode!==200){res.resume();return {rejected:res.statusCode}}
    assert.equal(res.headers['content-type'],'text/event-stream')
    let pending=''
    res.setEncoding('utf8')
    res.on('data',data=>{
      pending+=data
      let boundary
      while((boundary=pending.indexOf('\n\n'))>=0){
        input(pending.slice(0,boundary).replace(/^data: /,''))
        pending=pending.slice(boundary+2)
      }
      if(pending.length>64){invalid=true;finish()}
    })
    res.on('error',finish)
    res.on('close',finish)
    stop=()=>res.destroy()
  }else{
    const ws=new WebSocket(edge.site.replace('https:','wss:')+'/socket',
      {ca:edge.ca,origin,handshakeTimeout:4500,maxPayload:128,perMessageDeflate:false})
    ws.on('open',()=>ws.send('Bearer '+token))
    ws.on('message',data=>input(data.toString('utf8')))
    ws.on('error',finish)
    ws.on('close',finish)
    stop=()=>ws.terminate()
  }
  return {stop,values:()=>({version,received,ignored}),async wait(after){
    while(!closed&&version<=after)await until(notice.promise)
    assert.ok(!invalid&&!closed&&version>after,'通知只可包含合法版本号')
    return version
  },async ended(){
    while(!closed)await until(notice.promise)
    assert.ok(!invalid)
  }}
}
async function read(edge,token,known,status=200){
  const response=known==null?await edge.get('/api/ledger/summary',token):
    await edge.get('/api/revision',token,{'GoldLedger-Revision':String(known)})
  const data=[]
  for await(const chunk of response)data.push(chunk)
  assert.equal(response.statusCode,status)
  return status===200?JSON.parse(Buffer.concat(data)):null
}
function verify(page,actual){
  assert.equal(page.revision,actual.revision)
  assert.deepEqual(page.balances,actual.balances)
  assert.equal(page.rows.at(-1).id,actual.row.id)
  assert.equal(page.rows.at(-1).w,actual.row.w)
  assert.equal(page.role,'viewer')
}

test('临时 HTTPS 代理下的前台同步、乱序丢失、订阅空窗、断开补读和授权回收',{timeout:180000},async t=>{
  const lab=await tenant(t)
  const owner=(await lab.account('同步演练')).token
  await lab.setup(owner)
  const kinds=['sse','ws','poll']
  const tokens={}
  for(const kind of kinds)tokens[kind]=await lab.grant(owner,'核对'+kind)
  const dir=await mkdtemp(join(tmpdir(),'gl-notices-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  let revision=2
  const write=async()=>{
    const result=await lab.save(owner,revision,{action:'create',t:2,a:0,b:0,w:revision+1,d:day})
    assert.equal(result.revision,++revision)
    return result
  }
  const rounds=Number(process.env.GOLD_SYNC_ROUNDS??20)
  assert.ok(Number.isInteger(rounds)&&rounds>=2&&rounds<=60)
  await proxy(lab,dir,async edge=>{
    const {stream}=edge
    const streams=['sse','ws']
    const foreign='https://unrelated.example.org'
    assert.equal((await channel(edge,'sse',tokens.sse,foreign)).rejected,403)
    const wrong=await channel(edge,'ws',tokens.ws,foreign)
    await wrong.ended()
    assert.equal(wrong.values().received,0)
    for(const kind of kinds)assert.equal((await read(edge,tokens[kind])).revision,revision)
    // Commit between the first read and the first successful subscription.
    const gap=await write()
    const live={}
    for(const kind of streams){
      live[kind]=await channel(edge,kind,tokens[kind])
      assert.equal(await live[kind].wait(2),revision)
    }
    for(const kind of kinds)verify(await read(edge,tokens[kind],2),gap)
    const series={sse:[],ws:[],poll:[]}
    const reads={sse:0,ws:0,poll:0}
    const checks=stream.count()
    let nextPoll=performance.now()+1060,interval=0
    async function changed(kind,base,round){
      const token=tokens[kind]
      const half=80+((round*13)%41)
      let page
      if(kind==='poll'){
        do{
          await delay(Math.max(0,nextPoll-performance.now()))
          const start=performance.now()
          await delay(half)
          page=await read(edge,token,base)
          reads.poll++
          await delay(half)
          nextPoll=Math.max(start+1050+(interval++*87)%231,performance.now()+450)
        }while(page.revision===base)
      }else{
        // Only the server-authorized page is usable. Simulate one-way delivery
        // of a hint and one full round trip for the follow-up read.
        const hint=await live[kind].wait(base)
        await delay(2*half)
        page=await read(edge,token,base)
        reads[kind]++
        await delay(half)
        assert.ok(page.revision>=hint)
      }
      return {page,at:performance.now()}
    }
    const started=performance.now()
    for(let i=0;i<rounds;i++){
      const base=revision
      const updates=kinds.map(kind=>changed(kind,base,i))
      await delay(55+(i*233)%1240)
      const commit=await write()
      const when=performance.now()
      await stream.notify()
      for(const [index,result] of (await Promise.all(updates)).entries()){
        verify(result.page,commit)
        assert.ok(result.at>=when)
        series[kinds[index]].push(result.at-when)
      }
    }
    const transportChecks=stream.count()-checks
    assert.equal(transportChecks,2*rounds)
    for(const kind of kinds){
      const extra=kind==='poll'?{}:live[kind].values()
      if(kind!=='poll'){
        assert.equal(extra.received,3*(rounds+1))
        assert.equal(extra.ignored,2*(rounds+1))
      }
      t.diagnostic(JSON.stringify({kind,n:rounds,rtt:200,jitter:40,ms:Math.round(performance.now()-started),
        ...stats(series[kind]),reads:reads[kind],checks:kind==='poll'?0:rounds,...extra}))
    }
    // Simulate a missed frame with the transport still open, then a clean drop
    // followed by two independent writes. Each fallback is an authorized read.
    const before=revision
    const silent=await write()
    for(const kind of streams){
      assert.equal(live[kind].values().version,before)
      verify(await read(edge,tokens[kind],before),silent)
      live[kind].stop()
      await live[kind].ended()
    }
    await write()
    const lost=await write()
    for(const kind of kinds)verify(await read(edge,tokens[kind],before),lost)
    for(const kind of streams){
      live[kind]=await channel(edge,kind,tokens[kind])
      assert.equal(await live[kind].wait(before),revision)
    }
    const roster=await lab.api('devices',owner)
    for(const kind of kinds){
      const device=roster.devices.find(x=>x.username==='核对'+kind)
      assert.ok(device)
      await lab.api('devices/revoke',owner,{id:device.id})
      await read(edge,tokens[kind],revision,401)
    }
    const last=revision
    await write()
    await stream.notify()
    for(const kind of streams){
      await live[kind].ended()
      assert.equal(live[kind].values().version,last)
    }
    assert.equal((await channel(edge,'sse',tokens.sse)).rejected,401)
    const denied=await channel(edge,'ws',tokens.ws)
    await denied.ended()
    assert.equal(denied.values().received,0)
    assert.equal(stream.size(),0)
    const final=await read(edge,owner)
    assert.equal(final.revision,revision)
    assert.equal(final.entries,rounds+5)
  })
})
