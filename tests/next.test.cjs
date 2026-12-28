const {test}=require('node:test')
const assert=require('node:assert/strict')
const {randomBytes,createHash}=require('node:crypto')
const {readFileSync}=require('node:fs')
const {once}=require('node:events')
const {Client}=require('pg')
const {ledgerServer}=require('../server/service.mjs')
const {remoteService}=require('../src/remote.mjs')
const id=()=>randomBytes(16).toString('hex')

test('已提交回执跨连接去重，分页与版本绑定，历史读取保持完整',{skip:!process.env.GOLD_PG_TEST},async t=>{
  assert.ok(process.env.PGUSER&&process.env.PGHOST&&process.env.PGDATABASE)
  const schema='gl_ops_'+id()
  const admin=new Client()
  await admin.connect()
  await admin.query('CREATE SCHEMA '+schema)
  let server
  t.after(async()=>{
    if(server?.listening)await new Promise(done=>server.close(done))
    try{await admin.query('DROP SCHEMA '+schema+' CASCADE')}finally{await admin.end()}
  })
  await admin.query('SET search_path TO '+schema)
  for(const name of ['0001_baseline','0002_receipts']){
    await admin.query(readFileSync('prisma/migrations/'+name+'/migration.sql','utf8'))
  }
  const tokens=[id()+id(),id()+id()]
  for(const [i,token] of tokens.entries()){
    await admin.query("INSERT INTO operators(username,salt,verifier) VALUES($1,decode('01','hex'),decode('02','hex'))",['测试'+i])
    await admin.query("INSERT INTO sessions VALUES($1,$2,now()+interval '1 day')",[createHash('sha256').update(token).digest(),i+1])
  }
  let origin
  async function start(){
    const {prismaDatabase}=require('../dist/server/db/prisma.js')
    const database=await prismaDatabase({},schema)
    server=ledgerServer({database,adminKey:id()+id()})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    origin='http://127.0.0.1:'+server.address().port
    return remoteService(origin).session(tokens[0])
  }
  const post=(body,actor=0)=>fetch(origin+'/api/ledger',{method:'POST',headers:{Authorization:'Bearer '+tokens[actor]},body:JSON.stringify(body)})
  let a=await start()
  assert.equal((await a.summary()).receipts,true)
  const dir={names:['模拟甲'],profiles:[{type:'公司',stock:true}],links:[[]],labels:[],archived:[]}
  await a.submit(0,{action:'directory',directory:dir,opening:[0]})
  const create={action:'create',d:'2026-01-02',t:2,a:0,b:0,w:100}
  const body={...create,revision:1,operationId:id()}
  const pair=await Promise.all([post(body),post(body)])
  assert.deepEqual(pair.map(r=>r.status),[200,200])
  const saved=await pair[0].json()
  assert.deepEqual(await pair[1].json(),saved)
  assert.equal(saved.revision,2)
  assert.equal((await post({...body,w:200})).status,409)
  assert.equal((await post(body,1)).status,404)
  await assert.rejects(remoteService(origin).session(tokens[1]).lookup(body.operationId),{status:404})
  await new Promise(done=>server.close(done))
  a=await start()
  assert.deepEqual(await a.lookup(body.operationId),saved)
  assert.deepEqual(await (await post(Object.fromEntries(Object.entries(body).reverse()))).json(),saved)
  assert.equal((await post({...body,operationId:'bad'})).status,422)
  const invalid={...body,revision:2,operationId:id(),b:7}
  assert.equal((await post(invalid)).status,422)
  await assert.rejects(a.lookup(invalid.operationId),{status:404})
  // Fail the final insert, after the business and audit writes have run.
  await admin.query('ALTER TABLE operation_receipts ADD CONSTRAINT simulation CHECK(revision<3)')
  const interrupted={...create,revision:2,operationId:id()}
  assert.equal((await post(interrupted)).status,500)
  await admin.query('ALTER TABLE operation_receipts DROP CONSTRAINT simulation')
  await assert.rejects(a.lookup(interrupted.operationId),{status:404})
  assert.deepEqual((await a.read()).balances,[100])
  assert.equal((await a.head()).revision,2)
  let writes=0
  const dropped=remoteService(origin,async(url,init)=>{
    const reply=await fetch(url,init)
    if(init.method==='POST'){writes++;await reply.text();throw Error('模拟响应中断')}
    return reply
  }).session(tokens[0])
  await dropped.summary()
  assert.equal((await dropped.submit(2,create)).revision,3)
  assert.equal(writes,1)
  assert.equal((await a.head()).revision,3)
  // Same input with a distinct ID and current version must remain a distinct operation.
  assert.deepEqual((await a.read()).balances,[200])
  assert.deepEqual(await (await post(body)).json(),saved)
  assert.equal((await a.head()).revision,3)
  await admin.query("UPDATE operation_receipts SET expires=now() WHERE operation_id=$1",[body.operationId])
  await assert.rejects(a.lookup(body.operationId),{status:410})
  assert.equal((await post(body)).status,410)
  await a.summary()
  for(let rev=3;rev<107;rev++)await a.submit(rev,create)
  const initial=await a.summary()
  assert.equal(initial.rows.length,50)
  assert.equal(initial.entries,106)
  assert.deepEqual(initial.balances,[10600])
  const middle=await a.older(initial,initial.before,50)
  const oldest=await a.older(initial,middle.before,50)
  assert.deepEqual([...oldest.rows,...middle.rows,...initial.rows],(await a.read()).rows)
  assert.deepEqual((await a.complete(initial)).rows,(await a.read()).rows)
  assert.equal((await fetch(origin+'/api/ledger/page/107/99/1001',{headers:{Authorization:'Bearer '+tokens[0]}})).status,400)
  await a.submit(107,{action:'void',reference:saved.row.id,reason:'模拟作废'})
  await assert.rejects(a.complete(initial),{status:409})
  const latest=await a.complete(await a.summary())
  assert.equal(latest.rows[0].voided,'模拟作废')
  assert.deepEqual(latest.balances,[10500])
  const counts=await admin.query('SELECT (SELECT count(*) FROM ledger_events) events,count(*) receipts FROM operation_receipts')
  assert.deepEqual(counts.rows[0],{events:'108',receipts:'108'})
  await a.logout()
  await assert.rejects(a.lookup(body.operationId),{status:401})
})

test('回执未到时不自动重发，手动重试复用同一个 ID',async()=>{
  const sent=[]
  const api=remoteService('https://ledger.example.org',async (url,init)=>{
    if(url.endsWith('/summary'))return Response.json({entries:0,rows:[],before:0,revision:1,receipts:true})
    if(url.includes('/operations/'))return new Response(null,{status:404})
    sent.push(JSON.parse(init.body))
    if(sent.length===1)throw Error('连接断开')
    return Response.json({revision:2,balances:[0],opening:[0],directory:{
      names:['本店库存'],profiles:[{type:'本店',stock:true}],links:[[]],archived:[],labels:[]}})
  }).session(id()+id())
  await api.summary()
  const cmd={action:'opening',opening:[0]}
  await assert.rejects(api.submit(1,cmd),/连接断开/)
  assert.equal(sent.length,1)
  await assert.rejects(api.submit(1,{...cmd,opening:[2]}),/上一笔/)
  await api.submit(1,cmd)
  assert.equal(sent.length,2)
  assert.match(sent[0].operationId,/^[0-9a-f]{32}$/)
  assert.deepEqual(sent[0],sent[1])
})

test('分页响应重复或缺行会中止，不支持摘要的旧服务回退到原读取接口',async()=>{
  const old=remoteService('https://ledger.example.org',async url=>url.endsWith('/summary')?
    new Response(null,{status:404}):Response.json({revision:3,rows:[]})).session(id()+id())
  assert.deepEqual(await old.summary(),{revision:3,rows:[]})
  const first={before:2,revision:5,entries:3,rows:[{i:2}]}
  for(const rows of [[{i:0}],[{i:0},{i:0}],[{i:1},{i:0}]]){
    const client=remoteService('https://ledger.example.org',async()=>Response.json({
      revision:5,entries:3,before:0,rows
    })).session(id()+id())
    await assert.rejects(client.complete(first),/不连续/)
  }
})
