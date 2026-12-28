const {readFileSync}=require('node:fs')
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {once}=require('node:events')
const {randomBytes}=require('node:crypto')
const {onlineStore}=require('../src/online-store.mjs')
const {cloudService,generateKey}=require('../src/cloud.mjs')
const {postgresDatabase}=require('../server/database.mjs')
const {ledgerServer}=require('../server/service.mjs')
const {Client}=require('pg')

if(process.env.GOLD_PG_TEST){
  assert.ok(process.env.PGHOST&&process.env.PGUSER&&process.env.PGDATABASE,'必须显式指定隔离测试库')
}
const directory={names:['测试甲','测试乙'],labels:[],links:[[],[]],log:[]}
const opening=[2000,0]
const row=()=>({i:0,id:'ZC-1',d:'2026-01-02',t:1,a:0,b:1,w:500,note:'',files:[],pays:[],logs:[]})
const encode=async b=>'data:image/png;base64,'+Buffer.from(await b.arrayBuffer()).toString('base64')
const image=()=>({type:'转存单',src:'相册',who:'测试',time:'2026-01-02',blob:new Blob(['test'])})

test('请求中断时不改缓存、版本和原图，可重新连接确认提交结果',async()=>{
  let revision=0,bytes
  const client={
    head:async()=>({owner:1,revision}),
    readVersion:async()=>bytes,
    publish:async(base,value)=>{bytes=value;revision=base+1;throw Error('lost response')}
  }
  const store=await onlineStore(client)
  const transfer=row()
  transfer.files.push(image())
  await assert.rejects(store.write([transfer],opening,directory,0,encode),/lost response/)
  assert.equal(await store.read(),null)
  assert.ok(transfer.files[0].blob)
  const fresh=await onlineStore(client)
  const snap=await fresh.read()
  assert.equal(snap.revision,1)
  assert.equal(snap.rows.length,1)
  assert.equal(await fresh.getImage(snap.rows[0].files[0]),await encode(transfer.files[0].blob))
  await assert.rejects(fresh.seed({}),/conflict/)
  bytes[0]^=1
  await assert.rejects(onlineStore(client))
})

test('PostgreSQL 无外键，多端并发、原图、邀请码回滚、备份和权限隔离',{skip:!process.env.GOLD_PG_TEST},async t=>{
  const config={host:process.env.PGHOST||(process.platform==='darwin'?'/tmp':'localhost'),database:process.env.PGDATABASE||'goldledger_online'}
  const setup=new Client(config)
  await setup.connect()
  const schema='ledger_test_'+randomBytes(8).toString('hex')
  await setup.query('CREATE SCHEMA '+schema)
  t.after(async()=>{
    await setup.query('DROP SCHEMA '+schema+' CASCADE')
    await setup.end()
  })
  const database=await postgresDatabase({...config,options:'-c search_path='+schema},{legacy:true})
  const adminKey=randomBytes(32).toString('hex')
  const server=ledgerServer({database,adminKey})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const base='http://127.0.0.1:'+server.address().port
  const api=cloudService(base)
  const admin=async(path,data)=>{
    const result=await fetch(base+'/api/admin/'+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+adminKey},body:JSON.stringify(data)})
    assert.equal(result.status,200)
    return result.json()
  }
  assert.equal((await api.config()).online,true)
  assert.deepEqual(await database.rows("SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema=current_schema() AND constraint_type='FOREIGN KEY'"),[])
  for(const origin of ['https://localhost','capacitor://localhost','http://wails.localhost','wails://wails','https://other.example.org']){
    for(const path of ['book','admin/overview']){
      const response=await fetch(base+'/api/'+path,{method:'OPTIONS',headers:{Origin:origin}})
      assert.equal(response.headers.get('access-control-allow-origin'),path==='book'&&!origin.includes('other')?origin:null)
    }
  }
  const key=generateKey(),other=generateKey()
  const {id}=await api.register((await admin('invites',{})).invite,key)
  const {invite}=await admin('invites',{})
  await assert.rejects(api.register(invite,key))
  await api.register(invite,other)
  const client=await api.connect(key),second=await api.connect(key),isolated=await api.connect(other)
  const a=await onlineStore(client),b=await onlineStore(second)
  const transfer=row()
  transfer.files.push(image())
  await a.write([transfer],opening,directory,0,encode)
  await assert.rejects(b.write([],opening,directory,0,encode),/conflict/)
  assert.equal(await b.read(),null)
  assert.equal((await isolated.head()).revision,0)
  await assert.rejects(isolated.readVersion(1))
  const c=await onlineStore(second)
  const snapshot=await c.read()
  assert.deepEqual(snapshot.directory.archived,[])
  assert.equal(await c.getImage(snapshot.rows[0].files[0]),await encode(image().blob))
  snapshot.rows[0].voided='测试作废'
  const results=await Promise.allSettled([a,c].map(store=>store.write(snapshot.rows,opening,directory,1,encode)))
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.match(results.find(r=>r.status==='rejected').reason.message,/conflict/)
  const d=await onlineStore(client)
  assert.equal((await d.read()).rows[0].voided,'测试作废')
  assert.equal(await d.getImage(transfer.files[0]),await encode(image().blob))
  assert.equal((await client.head()).revision,2)
  const [{ledger}]=await database.rows('SELECT ledger FROM users WHERE id=?',id)
  assert.equal(ledger.includes(Buffer.from('测试甲')),false)
  for(let i=0;i<6;i++)await client.upload(Buffer.from([i]))
  assert.equal((await client.list()).copies.length,5)
  assert.equal((await admin('overview')).metrics.copies,5)
  await admin('status',{id,active:false})
  await assert.rejects(client.head(),/停用/)
  await assert.rejects(d.write([],opening,directory,2,encode))
  assert.equal((await d.read()).revision,2)
})

const {remoteService,serviceOrigin}=require('../src/remote.mjs')
test('原生服务仅允许 HTTPS 域名和桌面回环测试地址',()=>{
  assert.equal(serviceOrigin('ledger.example.org/'),'https://ledger.example.org')
  assert.equal(serviceOrigin('https://LEDGER.example.org:443'),'https://ledger.example.org')
  assert.equal(serviceOrigin('http://127.0.0.1:8787',true),'http://127.0.0.1:8787')
  for(const bad of ['http://127.0.0.1:8787','http://ledger.example.org','user@example.org','ledger.example.org/api','ledger.example.org?a','ledger.example.org#b'])assert.throws(()=>serviceOrigin(bad))
})

for(const driver of ['pg','prisma']){
test(driver+' 企业服务独立认证、原子记账、余额、并发拒绝、原图回滚和会话撤销',{skip:!process.env.GOLD_PG_TEST},async t=>{
  const config={host:process.env.PGHOST||(process.platform==='darwin'?'/tmp':'localhost'),database:process.env.PGDATABASE||'goldledger_online'}
  const setup=new Client(config)
  await setup.connect()
  const schema='company_test_'+randomBytes(8).toString('hex')
  await setup.query('CREATE SCHEMA '+schema)
  let server
  t.after(async()=>{
    if(server?.listening)await new Promise(done=>server.close(done))
    await setup.query('DROP SCHEMA '+schema+' CASCADE')
    await setup.end()
  })
  const options={...config,options:'-c search_path='+schema}
  const db=driver==='pg'?await postgresDatabase(options):await (async()=>{
    const {prismaDatabase}=require('../dist/server/db/prisma.js')
    await setup.query('SET search_path TO '+schema)
    await setup.query(readFileSync('prisma/migrations/0001_baseline/migration.sql','utf8'))
    await setup.query(readFileSync('prisma/migrations/0002_receipts/migration.sql','utf8'))
    return prismaDatabase(config,schema)
  })()
  const adminKey=randomBytes(32).toString('hex')
  server=ledgerServer({database:db,adminKey})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  const api=remoteService(base)
  const admin=async(path,body)=>fetch(base+'/api/admin/'+path,{
    method:body?'POST':'GET',headers:{Authorization:'Bearer '+adminKey},body:JSON.stringify(body)
  })
  assert.deepEqual(await db.rows("SELECT 1 FROM information_schema.table_constraints WHERE table_schema=current_schema() AND constraint_type='FOREIGN KEY'"),[])
  const password=randomBytes(18).toString('hex')
  const username='测试员甲'
  const {id}=await (await admin('operators',{username,password})).json()
  assert.ok(id)
  assert.equal((await admin('operators',{username,password})).status,409)
  assert.equal((await admin('operators',{username:'测试员乙',password})).status,200)
  assert.equal((await admin('operators',{username:'测试员丙',password:'short'})).status,400)
  assert.deepEqual(Object.keys((await (await admin('operators')).json()).users[0]).sort(),['enabled','id','username'])
  await assert.rejects(api.login(username,password+'x'),{status:401})
  const a=await api.login(username,password),b=await api.login('测试员乙',password)
  const bearer={Authorization:'Bearer '+a.token}
  assert.equal((await fetch(base+'/api/ledger')).status,401)
  assert.equal((await fetch(base+'/api/admin/operators',{headers:bearer})).status,401)
  assert.equal((await fetch(base+'/api/book/0',{headers:bearer,method:'POST',body:'x'})).status,404)
  assert.deepEqual((await a.read()).rows,[])
  for(const client of [a,b])assert.equal((await client.summary()).receipts,driver==='prisma')
  const dir={names:[],labels:[],profiles:[],links:[],archived:[]}
  for(const name of ['测试卡甲','测试卡乙']){
    dir.names.push(name);dir.profiles.push({type:'公司',stock:true});dir.links.push([])
    await a.submit(dir.names.length-1,{action:'directory',directory:dir,opening:dir.names.map(()=>0)})
  }
  await a.submit(2,{action:'opening',opening})
  const transfer={action:'create',t:1,a:0,b:1,d:'2026-01-02',w:500,id:'forged',balances:[0,0]}
  for(const patch of [{w:.1},{a:1},{d:'2026-02-31'},{t:9},{b:7}]){
    await assert.rejects(a.submit(3,{...transfer,...patch}),{status:422})
  }
  const race=await Promise.allSettled([a,b].map(c=>c.submit(3,transfer)))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(race.find(r=>r.status==='rejected').reason.status,409)
  const snap=await b.read()
  assert.deepEqual(snap.balances,[1500,500])
  assert.equal(snap.rows.length,1)
  const reference=snap.rows[0].id
  assert.equal(reference,'ZC260102-001')
  await assert.rejects(a.submit(4,{action:'opening',opening:[0,0]}),{status:422})
  await assert.rejects(a.submit(4,{action:'directory',directory:dir,opening:[0,0]}),{status:422})
  const proof={bytes:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',src:'相册',type:'转存单'}
  const attach={action:'attach',reference,payment:-1,files:[proof]}
  await assert.rejects(a.submit(4,{...attach,files:[proof,{}]}),{status:422})
  assert.deepEqual(await db.rows('SELECT asset FROM originals'),[])
  const file=(await a.submit(4,attach)).row.files[0]
  assert.equal(await b.getImage(file),proof.bytes)
  const cancel=await b.submit(5,{action:'void',reference,reason:'模拟作废'})
  assert.deepEqual(cancel.balances,opening)
  assert.equal(cancel.row.logs[0][0],'测试员乙')
  assert.equal(await b.getImage(cancel.row.files[0]),proof.bytes)
  await assert.rejects(a.submit(6,attach),{status:422})
  const purchase=await a.submit(6,{...transfer,t:0,price:8.45,total:1,w:1000})
  assert.equal(purchase.row.total,845)
  const sale=await b.submit(7,{...transfer,t:5,a:1,buyer:0,total:600})
  const pay={action:'payment',reference:sale.row.id,payment:{by:'测试',time:'2026-01-02 10:00',to:'现金',amount:600}}
  await a.submit(8,pay)
  await assert.rejects(a.submit(9,pay),{status:422})
  assert.equal((await b.head()).revision,9)
  assert.equal((await db.rows('SELECT revision FROM ledger_events')).length,9)
  await a.logout()
  await assert.rejects(a.read(),{status:401})
  const fresh=await api.login(username,password)
  // Revoke after the preliminary auth check but before the write transaction.
  const route=require('../server/online.mjs').onlineRoutes(db,adminKey)
  let received=false
  await assert.rejects(route({
    method:'POST',url:'/api/ledger',headers:{authorization:'Bearer '+fresh.token}
  },async()=>{
    received=true
    assert.equal((await admin('access',{id,enabled:false})).status,200)
    return {...transfer,revision:9}
  }),{status:401})
  assert.equal(received,true)
  await admin('access',{id,enabled:true})
  await assert.rejects(fresh.getImage(file),{status:401})
  await assert.rejects(fresh.submit(9,transfer),{status:401})
  assert.equal((await b.read()).revision,9)
  const submit=async(revision,directory,opening)=>b.submit(revision,{action:'directory',directory,opening})
  const changed=structuredClone(dir)
  changed.names.reverse()
  await assert.rejects(submit(9,changed,opening),{status:422})
  changed.names=[dir.names[0],null];changed.profiles[1]=null
  await assert.rejects(submit(9,changed,opening),{status:422})
  dir.names.push('测试待删除卡');dir.profiles.push({type:'个人',stock:true});dir.links.push([])
  const expanded=opening.concat(0)
  await submit(9,dir,expanded)
  const removed=structuredClone(dir)
  removed.names[2]=removed.profiles[2]=null
  await submit(10,removed,expanded)
  await assert.rejects(submit(11,dir,expanded),{status:422})
  const {commandFor}=require('../src/remote.mjs')
  const paid=structuredClone(purchase.row)
  paid.pays.push({amount:845,method:'现金',by:'测试',time:'2026-01-02 11:15',files:[]})
  const future=structuredClone(paid)
  future.pays[0].time='2099-01-01 10:30'
  await assert.rejects(b.submit(11,await commandFor(future,purchase.row)),{status:422})
  const booked=await b.submit(11,await commandFor(paid,purchase.row))
  const withProof=structuredClone(booked.row)
  withProof.pays[0].files.push(image())
  const withFile=await b.submit(12,await commandFor(withProof,booked.row,async()=>proof.bytes))
  assert.equal(await b.getImage(withFile.row.pays[0].files[0]),proof.bytes)
  assert.deepEqual(withFile.balances,booked.balances)
  const concurrent=structuredClone(removed)
  concurrent.names.push('模拟丙')
  concurrent.profiles.push({type:'公司',stock:true})
  concurrent.links.push([])
  const initial=expanded.concat(0)
  await submit(13,concurrent,initial)
  const deleting=structuredClone(concurrent)
  deleting.names[3]=deleting.profiles[3]=null
  const referencing={...transfer,b:3}
  const otherTab=api.session(b.token)
  await otherTab.summary()
  const competing=await Promise.allSettled([submit(14,deleting,initial),otherTab.submit(14,referencing)])
  assert.equal(competing.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(competing.find(r=>r.status==='rejected').reason.status,409)
  const current=await b.read()
  const deleted=current.directory.names[3]===null
  assert.equal(current.rows.some(r=>r.b===3),!deleted)
  await assert.rejects(deleted?b.submit(15,referencing):submit(15,deleting,initial),{status:422})
  await db.rows("UPDATE sessions SET expires=now()-interval '1 minute'")
  await assert.rejects(b.submit(15,transfer),{status:401})
  assert.equal((await db.rows('SELECT revision FROM company_book'))[0].revision,15)
  if(driver==='prisma'){
    const logged=await db.rows('SELECT revision FROM operation_receipts ORDER BY revision')
    assert.deepEqual(logged.map(r=>r.revision),Array.from({length:15},(_,i)=>i+1))
  }
})
}
