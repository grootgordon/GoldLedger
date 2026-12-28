const {test}=require('node:test')
const assert=require('node:assert/strict')
const {chmod,symlink}=require('node:fs/promises')
const {join}=require('node:path')
const {EventEmitter,once}=require('node:events')
const {config,send}=require('./http-fixture.cjs')
const {productionConfig}=require('../server/http/config.mts')
const {createGateway}=require('../server/http/gateway.mts')
const {writeHistory}=require('../server/http/history.mts')

test('生产入口只接受独立的凭据文件、私有代理和可校验证书的远端数据库',async t=>{
  const {env,dir,file}=await config(t)
  const {pool,gateway}=await productionConfig(env)
  assert.equal(pool.max,10)
  assert.equal(pool.ssl,false)
  assert.equal(gateway.bind,'127.0.0.1')
  const weak=await file('weak','0'.repeat(32))
  const shared=await file('shared',require('node:crypto').randomBytes(32).toString('hex'))
  await chmod(shared,0o644)
  const link=join(dir,'other')
  await symlink(env.GOLD_ADMIN_FILE,link)
  for(const change of [
    {GOLD_PUBLIC_ORIGIN:undefined},{GOLD_PUBLIC_ORIGIN:'http://ledger.example.org'},
    {GOLD_PUBLIC_ORIGIN:'https://ledger.example.org/'},{GOLD_PUBLIC_ORIGIN:'https://test@example.org'},
    {GOLD_ADMIN_ORIGIN:env.GOLD_PUBLIC_ORIGIN},{GOLD_ADMIN_ORIGIN:'http://admin.example.org'},
    {GOLD_BIND:'0.0.0.0'},{GOLD_BIND:'0.0.0.0',GOLD_TRUSTED_PROXY:'192.0.2.1'},
    {GOLD_ADMIN_PORT:env.PORT},{PORT:'80'},{GOLD_ADMIN_FILE:undefined},{GOLD_ADMIN_FILE:'relative'},
    {GOLD_ADMIN_FILE:weak},{GOLD_ADMIN_FILE:shared},{GOLD_ADMIN_FILE:link},{GOLD_ADMIN_FILE:env.GOLD_METRICS_FILE},
    {GOLD_PG_PASSWORD_FILE:env.GOLD_ADMIN_FILE},{GOLD_METRICS_FILE:env.GOLD_PG_PASSWORD_FILE},
    {GOLD_PG_SCHEMA:'public'},{GOLD_PG_SCHEMA:'pg_catalog'},{PGDATABASE:'postgres'},
    {PGUSER:'postgres'},{PGHOST:'remote.example.org'},{PGPORT:'not-valid'},{DEBUG:'on'},
    {PGOPTIONS:'invalid'},{PGSSLMODE:'disable'},{PGPASSWORD:'invalid'},{DATABASE_URL:'invalid'},
    {GOLD_ADMIN_KEY:'invalid'},{PGSERVICE:'invalid'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'}
  ])await assert.rejects(productionConfig({...env,...change}))
  assert.equal((await productionConfig({...env,GOLD_BIND:'0.0.0.0',GOLD_TRUSTED_PROXY:'172.25.0.2',
    GOLD_METRICS_FILE:undefined})).gateway.metricsKey,undefined)
})

test('旧接口在同一版本逐段回传，慢客户端不会提前再取数据，冲突、身份失效和缺页都不能混入快照',async()=>{
  const req={headers:{}}
  const head={opening:[0],balances:[1],revision:501,username:'模拟成员',directory:{},entries:501}
  const rows=Array.from({length:head.entries},(_,i)=>({i}))
  function socket(){
    return Object.assign(new EventEmitter(),{text:'',blocked:true,setHeader(){},
      write(data){this.text+=data;return !this.blocked},end(data){this.ended=true;this.text+=data}})
  }
  for(const mode of ['ok','version','revoked','missing','disconnect','changed']){
    const res=socket()
    let calls=0
    const work=writeHistory(req,res,async({url,headers})=>{
      calls++
      assert.equal(headers,req.headers)
      if(url.endsWith('summary'))return head
      if(mode==='revoked'&&calls===3)throw Object.assign(Error(),{status:401})
      if(mode==='changed'&&calls===3)throw Object.assign(Error(),{status:409})
      const [rev,before,limit]=url.split('/').slice(-3).map(Number)
      assert.equal(rev,501)
      assert.ok(limit<=250)
      const part=rows.slice(before-limit,before)
      if(mode==='missing'&&calls===3)part.pop()
      return {entries:501,revision:mode==='version'&&calls===3?502:501,before:before-limit,rows:part}
    })
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(calls,2)
    assert.equal(res.listenerCount('drain'),1)
    res.blocked=false
    res.emit(mode==='disconnect'?'close':'drain')
    if(mode==='ok'){
      await work
      assert.equal(calls,4)
      assert.deepEqual(JSON.parse(res.text),{revision:501,opening:[0],balances:[1],username:'模拟成员',directory:{},rows})
    }else{
      await assert.rejects(work)
      assert.throws(()=>JSON.parse(res.text))
      assert.ok(!res.ended)
    }
    assert.equal(res.listenerCount('drain'),0)
    assert.equal(res.listenerCount('error'),0)
    assert.equal(res.listenerCount('close'),0)
  }
})

test('大图和全账有独立并发上限，登录、普通读写各自限流，关闭可重入',async t=>{
  const {env}=await config(t)
  const {gateway}=await productionConfig(env)
  let count=0,closed=0,release
  const events=new EventEmitter()
  const block=new Promise(resolve=>release=resolve)
  const service=createGateway(gateway,{rows:async()=>[{ready:1}],close:async()=>{closed++}},
    async(req,res)=>{
      if(req.url==='/api/ledger'||req.url.startsWith('/api/originals/')){
        count++
        events.emit('started')
        await block
      }
      res.end()
    })
  await service.listen()
  try{
    const wait=[]
    for(const [n,path] of [[2,'/api/ledger'],[4,'/api/originals/test']]){
      const expected=count+n
      for(let i=0;i<n;i++)wait.push(send(env,path))
      while(count<expected)await once(events,'started',{signal:AbortSignal.timeout(3000)})
      assert.equal((await send(env,path)).status,429)
    }
    for(let i=0;i<60;i++)assert.equal((await send(env,'/api/login',{body:{}})).status,200)
    const limited=await send(env,'/api/login',{body:{}})
    assert.equal(limited.status,429)
    assert.equal(limited.headers['retry-after'],'60')
    assert.equal((await send(env,'/api/revision')).status,200)
    assert.equal((await send(env,'/api/login',{client:'192.0.2.2',body:{}})).status,200)
    const stop=service.close()
    assert.equal(stop,service.close())
    release()
    for(const result of await Promise.all(wait))assert.equal(result.status,200)
    await stop
    assert.equal(closed,1)
  }finally{release();await service.close()}
})

test('生产入口要求完整的记账、流程、原图及快照读取能力',()=>{
  const {onlineHandler}=require('../server/http/application.mts')
  const ready={online:true,access:true,receipts:true,cancellations:true,facts:true,originals:true,
    workflow:true,readTransaction:()=>{}}
  const construct=db=>onlineHandler(db,'a'.repeat(32),()=>{},new URL('file:///'),true)
  assert.equal(typeof construct(ready),'function')
  for(const key of Object.keys(ready)){
    assert.throws(()=>construct({...ready,[key]:undefined}),/缺少生产账本能力/)
  }
  assert.throws(()=>construct({...ready,legacy:true}),/缺少生产账本能力/)
})
