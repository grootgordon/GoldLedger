const {test}=require('node:test')
const {resolve}=require('node:path')
const assert=require('node:assert/strict')
const {cluster,isolatedCommand,deployTarget,runtimeTarget}=require('./cluster.cjs')
const {id,day,proof}=require('./tenant.cjs')
const {checkReferences}=require('../dist/server/db/verify.js')
const {verifyRuntime,grantRuntime}=require('../dist/server/db/runtime.js')
const {prismaDatabase}=require('../dist/server/db/prisma.js')
const {openPilot}=require('../dist/server/db/pilot.js')
const {history,versions,migration}=require('../dist/server/db/history.js')
const {onlineRoutes}=require('../server/online.mjs')

function apiFor(db,adminKey){
  const call=onlineRoutes(db,adminKey)
  return (path,token,body)=>call({url:'/api/'+path,method:body?'POST':'GET',
    headers:token?{authorization:'Bearer '+token}:{}},async()=>body)
}
async function populatePrior(target,adminKey,count=2){
  const {manager,schema,credentials}=target
  const {PGHOST,PGPORT}=process.env
  const url=new URL('postgresql://localhost')
  url.username=credentials.user
  url.password=credentials.password
  if(PGHOST.startsWith('/'))url.searchParams.set('host',PGHOST)
  else url.hostname=PGHOST
  url.port=PGPORT||'5432'
  url.pathname='/'+target.database
  url.searchParams.set('schema',schema)
  // Replay the reviewed historical migrations without editing their checksums.
  for(const name of versions.slice(0,count||1)){
    await manager.query(migration(name))
    if(count)await isolatedCommand({...target.env(),GOLD_MIGRATION_URL:url.href},
      resolve('node_modules/prisma',require('prisma/package.json').bin.prisma),'migrate','resolve','--applied',name)
    await checkReferences(manager,schema)
  }
  const previous=await prismaDatabase(credentials,schema)
  try{
    const api=apiFor(previous,adminKey)
    const login={username:'模拟旧成员',password:id()}
    await api('admin/operators',adminKey,{...login,role:'owner'})
    const {token}=await api('login',null,login)
    const save=(revision,fields)=>api('ledger',token,{operationId:id(),revision,...fields,
      ...(count<2?{operationId:undefined}:{})})
    const directory={names:['模拟甲'],profiles:[{type:'公司',stock:true}],links:[[]],archived:[],labels:[]}
    await save(0,{action:'directory',directory,opening:[1000]})
    const {row}=await save(1,{action:'create',t:0,w:3210,a:0,b:0,d:day,price:101.5})
    const reference=row.id
    await save(2,{action:'payment',reference,payment:{amount:3100,by:'经办甲',time:day+' 10:20',method:'现金'}})
    const operationId=id()
    const picture=await save(3,{action:'attach',reference,payment:0,files:[proof],operationId})
    return {login,token,reference,picture,operationId,before:await api('ledger',token)}
  }finally{await previous.close()}
}

test('旧版两次迁移的非空库升级，原账号与凭证保持完整，受限身份独立运行和恢复',async t=>{
  const lab=await cluster(t)
  const target=await lab.fresh()
  const {manager,schema,credentials,service}=target
  const adminKey=id()+id(),runtime=lab.runtime.user
  const previous=await populatePrior(target,adminKey)
  assert.equal(await history(manager,true),2)
  await deployTarget(target,'check')
  await deployTarget(target,'upgrade')
  assert.equal(await history(manager),versions.length)
  await checkReferences(manager,schema)
  await assert.rejects(openPilot(credentials,schema,true),/运行身份/)
  await assert.rejects(openPilot(service,schema,true))
  await assert.rejects(grantRuntime(manager,lab.owner.user,schema),/必须分开/)
  await grantRuntime(manager,runtime,schema)
  await runtimeTarget(target,'check')
  await runtimeTarget(target,'grant')
  await manager.query('GRANT UPDATE ON TABLE ledger_events TO '+runtime)
  await assert.rejects(openPilot(service,schema,true),/权限/)
  await manager.query('REVOKE UPDATE ON TABLE ledger_events FROM '+runtime)
  await manager.query('REVOKE UPDATE (expires) ON TABLE sessions FROM '+runtime)
  await assert.rejects(openPilot(service,schema,true),/权限/)
  await grantRuntime(manager,runtime,schema)
  await verifyRuntime(manager,runtime,schema)
  const app=await lab.connect({...service,options:'-c search_path='+schema})
  for(const sql of [
    'CREATE TABLE gl_would_create(id integer)','CREATE TEMP TABLE gl_would_create(id integer)',
    'SELECT logs FROM _prisma_migrations LIMIT 0','DELETE FROM operators WHERE false',
    'UPDATE entries SET reference=reference WHERE false','UPDATE sessions SET digest=digest WHERE false',
    'UPDATE ledger_events SET action=action WHERE false','DELETE FROM originals WHERE false',
    'UPDATE security_events SET action=action WHERE false','DELETE FROM operation_receipts WHERE false',
    'UPDATE operation_receipts SET result=NULL WHERE false','UPDATE cancelled_operations SET revision=revision WHERE false',
    'DELETE FROM entry_facts WHERE false','UPDATE payment_facts SET line=line WHERE false',
    'DELETE FROM posting_documents WHERE false','UPDATE posting_documents SET command=command WHERE false',
    'UPDATE posting_events SET reason=reason WHERE false','DELETE FROM posting_policies WHERE false',
    'UPDATE daily_facts SET day=day WHERE false','DELETE FROM daily_facts WHERE false',
    'UPDATE entry_terms SET terms=terms WHERE false','DELETE FROM entry_terms WHERE false'
  ])await assert.rejects(app.query(sql),{code:'42501'})
  await lab.disconnect(app)
  const connection=await openPilot(service,schema,true)
  const api=apiFor(connection,adminKey)
  const {token,operationId,picture,before,reference}=previous
  const file=picture.row.pays[0].files[0].asset
  let current
  try{
    assert.deepEqual(await api('ledger',token),before)
    const snap=await api('ledger/summary',token)
    assert.equal(snap.role,'legacy')
    assert.equal(snap.paired,false)
    assert.equal(snap.dueOut,29482)
    assert.equal(snap.balances[0],4210)
    assert.equal((await api('originals/'+file,token)).bytes,proof.bytes)
    assert.deepEqual(await api('operations/'+operationId,token),picture)
    await assert.rejects(api('invitations',token,{username:'邀请甲',role:'editor'}),{status:403})
    const joined={username:'模拟管理员',password:id(),role:'owner'}
    await api('admin/operators',adminKey,joined)
    const {token:owner}=await api('login',null,joined)
    const invitation=await api('invitations',owner,{username:'记账甲',role:'editor'})
    const {token:editor}=await api('join',null,{code:invitation.code,device:'Windows'})
    const sale=await api('ledger',editor,{action:'create',operationId:id(),revision:4,
      t:5,a:0,b:0,buyer:0,w:1080,d:day,total:10200})
    await api('ledger',owner,{action:'payment',operationId:id(),revision:5,
      reference:sale.row.id,payment:{amount:1000,by:'经办乙',time:day+' 11:00',to:'银行转账'}})
    await api('ledger',token,{action:'void',operationId:id(),revision:6,reference,reason:'模拟操作'})
    assert.deepEqual(await api('operations/'+id()+'/resolve',editor,{revision:7}),{state:'cancelled'})
    const devices=(await api('devices',owner)).devices
    await api('devices/revoke',owner,{id:devices.find(d=>d.role==='editor').id})
    await assert.rejects(api('revision',editor),{status:401})
    const {users}=await api('admin/operators',adminKey)
    const legacy=users.find(u=>u.role==='legacy')
    await api('admin/role',adminKey,{id:legacy.id,role:'viewer'})
    await assert.rejects(api('revision',token),{status:401})
    const {token:reader}=await api('login',null,previous.login)
    await assert.rejects(api('originals/'+file,reader),{status:403})
    await api('admin/reset',adminKey,{id:legacy.id,password:id()})
    await assert.rejects(api('revision',reader),{status:401})
    await api('invitations',owner,{username:'待加入设备',role:'viewer'})
    const latest=await api('ledger/summary',owner)
    assert.equal(latest.dueIn,9200)
    assert.equal(latest.dueOut,0)
    assert.deepEqual(latest.balances,[-80])
    current={owner,latest,joined}
    assert.ok((await api('admin/audit',adminKey)).events.length>5)
  }finally{await connection.close()}
  await deployTarget(target,'check')
  await isolatedCommand(target.env(target.service),'dist/server/db/audit.js')
  await deployTarget(target,'recover')
  await checkReferences(manager,schema)
  const recovered=await openPilot(service,schema,true)
  try{
    const after=apiFor(recovered,adminKey)
    await assert.rejects(after('revision',current.owner),{status:401})
    const {token:fresh}=await after('login',null,current.joined)
    assert.deepEqual(await after('ledger/summary',fresh),current.latest)
    assert.equal((await after('originals/'+file,fresh)).bytes,proof.bytes)
    assert.equal((await manager.query('SELECT 1 FROM device_invites')).rowCount,0)
  }finally{await recovered.close()}
})

for(const count of [0,6]){
  test('隔离副本从 public 迁出，保留单号、款项、原图和身份序列，起点 '+count,async t=>{
    const lab=await cluster(t),target=await lab.fresh({empty:true})
    const {database,schema,manager,credentials,service}=target
    const key=id()+id()
    await manager.query('SET search_path TO public')
    const before=await populatePrior({...target,schema:'public'},key,count)
    const env={...target.env(),GOLD_RESTORE_TARGET:database}
    const isolate=(args=[],changes={})=>isolatedCommand({...env,...changes},'dist/server/db/isolate.js',...args)
    const change=async(sql,expected)=>{
      const c=await lab.connect(credentials)
      try{
        const reply=await c.query(sql)
        if(expected!==undefined)assert.deepEqual(reply.rows,expected)
      }finally{await lab.disconnect(c)}
    }
    await manager.query('CREATE TABLE public.backups (sample int)')
    await manager.query('INSERT INTO public.backups VALUES (1)')
    await assert.rejects(isolate(['move']))
    await lab.disconnect(manager)
    const verifyOriginal=()=>change("SELECT to_regclass('ledger.entries') IS NULL AS empty, "+
      "(SELECT count(*) FROM public.entries)::int AS rows",[{empty:true,rows:1}])
    await assert.rejects(isolate(['move'],{GOLD_RESTORE_TARGET:'different'}))
    await assert.rejects(isolate(['move'],{GOLD_PG_SCHEMA:'public'}))
    await change('CREATE SCHEMA ledger')
    await assert.rejects(isolate(['move']))
    await change('DROP SCHEMA ledger')
    await change('GRANT SELECT ON public.entries TO '+service.user)
    await assert.rejects(isolate(['move']))
    await change('REVOKE SELECT ON public.entries FROM '+service.user)
    await change('ALTER TABLE public.ledger_events ADD COLUMN drift integer')
    await assert.rejects(isolate(['move']))
    await change('ALTER TABLE public.ledger_events DROP COLUMN drift')
    await change("SELECT setval('public.operators_id_seq',1,false)")
    await assert.rejects(isolate(['move']))
    await change("SELECT setval('public.operators_id_seq',1,true)")
    await verifyOriginal()
    const next=count?'upgrade':'adopt'
    assert.ok((await isolate()).includes(next))
    await verifyOriginal()
    assert.ok((await isolate(['move'])).includes(next))
    await change("SELECT to_regclass('public.entries') IS NULL AS moved,"+
      " (SELECT sample FROM public.backups) AS retained",[{moved:true,retained:1}])
    await assert.rejects(isolate(['move']))
    await deployTarget(target,'check')
    await deployTarget(target,next)
    await deployTarget(target,'recover')
    await runtimeTarget(target,'grant')
    const db=await openPilot(service,schema,true)
    try{
      const api=apiFor(db,key)
      await assert.rejects(api('revision',before.token),{status:401})
      const {token}=await api('login',null,before.login)
      assert.deepEqual(await api('ledger',token),before.before)
      const asset=before.picture.row.pays[0].files[0].asset
      assert.equal((await api('originals/'+asset,token)).bytes,proof.bytes)
      if(count)assert.deepEqual(await api('operations/'+before.operationId,token),before.picture)
      const report=await api('report',token,{revision:4,from:day,to:day})
      assert.deepEqual([report.paid,report.closingMg],[3100,4210])
      assert.equal((await api('search',token,{revision:4,q:before.reference})).rows[0].id,before.reference)
      assert.equal((await api('admin/operators',key,{username:'模拟新成员',password:id(),role:'viewer'})).id,2)
      const ticket=await api('ledger',token,{action:'create',operationId:id(),revision:4,d:day,t:2,a:0,b:0,w:2})
      assert.equal(ticket.row.i,1)
    }finally{await db.close()}
  })
}

test('第七版非空账本升级到第八版，旧回执不补记，升级后直接记账和审批可同时使用',async t=>{
  const lab=await cluster(t),target=await lab.fresh()
  const {manager,schema,credentials,service}=target
  const key=id()+id()
  const stored=await populatePrior(target,key,7)
  const old=await prismaDatabase(credentials,schema)
  const command={action:'create',operationId:id(),scope:{names:['模拟甲','模拟甲']},
    t:2,a:0,b:0,w:19,d:day}
  let receipt
  try{
    const prior=apiFor(old,key)
    const summary=await prior('ledger/summary',stored.token)
    assert.equal(summary.postingMode,undefined)
    assert.equal(summary.objectWrites,true)
    receipt=await prior('ledger',stored.token,command)
    assert.equal(receipt.revision,5)
    assert.equal(receipt.documentNumber,undefined)
    assert.equal(receipt.ticket,undefined)
  }finally{await old.close()}
  assert.equal(await history(manager,true),7)
  await deployTarget(target,'check')
  assert.equal(await history(manager,true),7)
  assert.equal((await manager.query("SELECT to_regclass('posting_documents') AS name")).rows[0].name,null)
  await deployTarget(target,'upgrade')
  await runtimeTarget(target,'grant')
  await deployTarget(target,'check')
  await checkReferences(manager,schema)
  const live=await openPilot(service,schema,true)
  try{
    const api=apiFor(live,key)
    const {token}=await api('login',null,stored.login)
    const current=await api('ledger/summary',token)
    assert.equal(current.postingMode,'direct')
    assert.equal(current.workOpen,false)
    assert.equal(current.revision,5)
    assert.deepEqual(current.balances,[4229])
    assert.deepEqual(await api('ledger',token,command),receipt)
    assert.deepEqual(await api('operations/'+stored.operationId,token),stored.picture)
    const original=stored.picture.row.pays[0].files[0].asset
    assert.equal((await api('originals/'+original,token)).bytes,proof.bytes)
    assert.equal((await manager.query('SELECT count(*)::int AS n FROM posting_documents')).rows[0].n,0)
    const {code}=await api('invitations',token,{username:'模拟新设备',role:'editor'})
    const {token:writer}=await api('join',null,{code,device:'Android'})
    const listing=await api('workflow',token)
    assert.equal(listing.members.length,1)
    assert.equal(listing.members[0].mode,'direct')
    await api('workflow',token,{operationId:id(),action:'policy',member:listing.members[0].id,
      previous:'direct',mode:'approval'})
    const queued=await api('ledger',writer,{...command,operationId:id(),scope:{...command.scope,mode:'approval'}})
    assert.equal(queued.revision,5)
    const next=await api('ledger',token,{...command,operationId:id()})
    assert.equal(next.revision,6)
    const approve={operationId:id(),action:'approve',number:queued.ticket.number}
    await api('workflow',token,approve)
    await api('workflow',token,approve)
    const final=await api('ledger/summary',token)
    assert.equal(final.revision,7)
    assert.equal(final.entries,4)
    assert.deepEqual(final.balances,[4267])
    assert.deepEqual(await api('ledger',token,command),receipt)
  }finally{await live.close()}
  await checkReferences(manager,schema)
  await deployTarget(target,'check')
  await isolatedCommand(target.env(service),'dist/server/db/audit.js')
})
