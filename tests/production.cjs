const {test}=require('node:test')
const assert=require('node:assert/strict')
const {setTimeout:delay}=require('node:timers/promises')
const {cluster,deployTarget,runtimeTarget}=require('./cluster.cjs')
const {config,send,production}=require('./http-fixture.cjs')
const {id,day,proof}=require('./tenant.cjs')

async function until(check,timeout=3000) {
  const end=Date.now()+timeout
  do{
    if(await check())return
    await delay(40)
  }while(Date.now()<end)
  assert.fail('未在时限内达到预期状态')
}

test('受限 PostgreSQL 生产进程隔离管理和业务、合成读写、就绪探测、平滑关停与重启后核实',async t=>{
  const lab=await cluster(t)
  const target=await lab.fresh()
  await deployTarget(target,'init')
  const {env,admin,metrics,password,dir}=await config(t,target)
  const rejected=async(change={},argv)=>{
    const service=await production({...env,...change},{expectFailure:true,argv})
    assert.equal(service.leaked([admin,password,metrics,dir,target.database]),false)
  }
  await rejected({},['--online'])
  await rejected({GOLD_ADMIN_FILE:''})
  await rejected()
  await runtimeTarget(target,'grant')
  const {manager}=target
  const check=async(path,options,status=200)=>{
    const res=await send(env,path,options)
    assert.equal(res.status,status,'HTTP '+res.status+'，预期 '+status+' '+path.split('/').slice(0,3).join('/'))
    assert.equal(res.headers['cache-control'],'no-store')
    assert.equal(res.headers['x-content-type-options'],'nosniff')
    assert.equal(res.headers['x-frame-options'],'DENY')
    assert.ok(!res.headers['access-control-allow-origin'])
    if(status>=400)assert.equal(res.bytes.length,0)
    return res
  }
  const api=async(path,token,body,status=200)=>{
    const res=await check('/api/'+path,{token,body,admin:path.startsWith('admin/')},status)
    if(status>=400)return
    assert.equal(res.headers['content-type'],'application/json')
    return JSON.parse(res.bytes)
  }
  const user={username:'测试管理甲',password:id()}
  const op=id()
  const secrets=[admin,metrics,password,dir,target.database,user.username,user.password,op]
  let service=await production(env)
  try{
    const page=await check('/')
    assert.equal(page.headers['strict-transport-security'],'max-age=31536000')
    assert.match(page.headers['content-security-policy'],/script-src 'self'/)
    assert.ok(!page.headers['content-security-policy'].includes('unsafe-inline'))
    assert.ok(page.bytes.includes('/app.js'))
    for(const path of ['/app.css','/app.js','/index.html','/touch.png','/licenses/AGPL-3.0-only.txt',
      '/licenses/fflate.txt','/licenses/pinyin-pro.txt'])await check(path)
    await check('/',{admin:true},303)
    for(const path of ['/admin','/admin.js','/admin.html','/admin.css','/touch.png']){
      const page=await check(path,{admin:true})
      assert.equal(page.headers['strict-transport-security'],undefined)
    }
    for(const path of ['/admin','/admin.css','/admin.html','/admin.js','/api/admin/operators',
      '/api/admin/other/','/metrics','/admin%2Ehtml','/../admin','//admin','/api/revision?token=redacted',
      '/native.js','/cloud.mjs','/admin?','/api/admin'])await check(path,{token:admin},404)
    for(const path of ['/app.js','/app.css','/index.html','/api/login','/api/ledger','/api/config','/api/revision'])
      await check(path,{admin:true,token:admin},404)
    await check('/api/config',{proxy:false},403)
    await check('/admin',{admin:true,proxy:true},403)
    for(const headers of [
      {Host:'unknown.example.org'},{Origin:'https://other.example.org'},{Origin:'null'},
      {Origin:'capacitor://localhost'},{'X-Forwarded-Proto':'http'},
      {'X-Forwarded-Host':'another.example.org'},{'X-Forwarded-For':'192.0.2.3,192.0.2.4'},
      {'Sec-Fetch-Site':'cross-site'}
    ])await check('/api/config',{headers},403)
    await check('/api/config',{headers:{Origin:env.GOLD_PUBLIC_ORIGIN,'Sec-Fetch-Site':'same-origin'}})
    await check('/api/config',{headers:{'X-Forwarded-Host':['test','test']}},400)
    await check('/api/config',{method:'OPTIONS'},405)
    await check('/api/config',{method:'PUT'},405)
    await check('/api/config',{body:{},method:'GET',headers:{'Content-Length':'2'}},400)
    await check('/api/login',{body:{},headers:{'Content-Type':'text/plain'}},415)
    await check('/api/login',{body:{},headers:{'Content-Encoding':'gzip'}},415)
    await check('/api/login',{body:{},headers:{'Content-Type':'application/json; charset=utf-8'}},400)
    await check('/api/login',{body:'0'.repeat(4097),raw:true},413)
    await check('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
      chunks:['0'.repeat(4096),'1']},413)
    await check('/api/ledger',{body:'',headers:{'Content-Length':String(32*1024*1024+1)}},413)
    await check('/api/login',{raw:true,body:Buffer.from([34,255,34])},400)
    await check('/api/login',{body:{},headers:{Expect:'100-continue'}},417)
    for(const path of ['/livez','/readyz']){
      assert.equal((await check(path)).bytes.toString(),'ok\n')
      await check(path,{proxy:false,headers:{Host:'127.0.0.1:'+env.PORT}})
    }
    await check('/metrics',{admin:true},401)
    await check('/metrics',{admin:true,token:admin},401)
    await check('/api/admin/operators',{admin:true,token:metrics},401)
    await api('admin/operators',admin,{...user,role:'owner'})
    const {token}=await api('login',null,{...user,device:'Windows'})
    secrets.push(token)
    await api('admin/operators',token,undefined,401)
    await api('ledger',admin,undefined,401)
    const before=await api('ledger',token)
    assert.deepEqual(before.rows,[])
    assert.deepEqual(Object.keys(before).sort(),['balances','directory','opening','revision','rows','username'])
    const directory={names:['库存'],profiles:[{type:'本店',stock:true}],links:[[]],labels:[],archived:[]}
    await api('ledger',token,{operationId:id(),revision:0,action:'directory',directory,opening:[1000]})
    const command={operationId:op,action:'create',t:2,a:0,b:0,d:day,w:120,revision:1,note:'样本验收'}
    await manager.query('BEGIN')
    await manager.query('SELECT id FROM company_book WHERE id=1 FOR UPDATE')
    const saving=api('ledger',token,command)
    try{
      await until(async()=>(await lab.admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock' AND usename=$2",
        [target.database,target.service.user])).rowCount>0)
      const m=(await check('/metrics',{admin:true,token:metrics})).bytes.toString()
      assert.match(m,/goldledger_database_lock_waiting [1-9]/)
      assert.match(m,/goldledger_pool_open \d+/)
      assert.match(m,/goldledger_memory_peak_rss_bytes [1-9]\d+/)
      assert.match(m,/goldledger_originals_storage_bytes \d+/)
      assert.match(m,/goldledger_http_requests_total\{route="admin",status="4xx"\}/)
      assert.match(m,/goldledger_http_request_duration_seconds_bucket\{route="login",le="0.3"\}/)
      assert.equal([...secrets,'/api/','192.0.2.1','样本验收'].some(value=>m.includes(value)),false)
      service.child.kill('SIGTERM')
      await delay(85)
      assert.equal(service.child.exitCode,null)
    }finally{await manager.query('ROLLBACK')}
    const accepted=await saving
    assert.equal(accepted.revision,2)
    await service.stop()
    assert.equal(service.leaked(secrets),false)
    service=await production(env)
    assert.deepEqual(await api('ledger',token,command),accepted)
    assert.deepEqual(await api('operations/'+op,token),accepted)
    const snapshot=await api('ledger',token)
    assert.deepEqual(snapshot.rows,[accepted.row])
    assert.deepEqual(snapshot.balances,accepted.balances)
    const picture=await api('ledger',token,{operationId:id(),action:'attach',revision:2,
      reference:accepted.row.id,payment:-1,files:[proof]})
    const asset=picture.row.files[0].asset
    const image=await check('/api/originals/'+asset+'/bytes',{token})
    assert.equal(image.headers['content-type'],'image/png')
    assert.deepEqual(image.bytes,Buffer.from(proof.bytes.split(',')[1],'base64'))
    // Hold an exclusive lock to simulate a stalled backend without touching
    // any other database, schema, session or service on the cluster.
    await manager.query('BEGIN')
    try{
      await manager.query('LOCK TABLE ledger_totals IN ACCESS EXCLUSIVE MODE')
      await delay(1100)
      assert.equal((await send(env,'/readyz')).status,503)
      await check('/livez')
    }finally{await manager.query('ROLLBACK')}
    await until(async()=>(await send(env,'/readyz')).status===200)
    await api('logout',token,{})
    await api('revision',token,undefined,401)
    assert.equal(service.leaked([...secrets,asset,accepted.row.id]),false)
  }finally{await service.stop()}
  await deployTarget(target,'check')
})
