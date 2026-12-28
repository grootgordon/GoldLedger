const {test}=require('node:test')
const assert=require('node:assert/strict')
const {tenant,day,id,proof}=require('./tenant.cjs')
const pg={skip:!process.env.GOLD_PG_TEST}
const period={from:day,to:day}

test('全账待收付不依赖近期页，按单查账、原单收付与报表日期可交叉核对',pg,async t=>{
  const {account,grant,api,setup,save,admin,restart}=await tenant(t)
  const a=(await account()).token,b=await grant(a,'入账端','editor'),viewer=await grant(a,'查看端')
  await setup(a)
  const purchase={action:'create',t:0,a:1,b:1,d:day,w:10125,price:736.125,note:'复核 30%'}
  const buy=(await save(a,2,purchase)).row
  assert.equal(buy.total,745327)
  const pay={action:'payment',reference:buy.id,payment:{amount:500001,time:day+' 11:00',method:'现金',by:'模拟'}}
  await save(b,3,pay)
  const move=(await save(a,4,{action:'create',t:1,a:1,b:0,d:day,w:3005})).row
  const sale=(await save(b,5,{action:'create',t:5,a:0,b:0,buyer:1,d:day,w:1005,price:799})).row
  assert.equal(sale.total,80300)
  const payment={amount:50000,time:day+' 12:00',to:'现金',by:'模拟'}
  await save(a,6,{action:'payment',reference:sale.id,payment})
  await save(b,7,{action:'payment',reference:sale.id,payment:{...payment,amount:30301}},422)
  const own=(await save(b,7,{action:'create',t:6,a:0,b:0,d:day,w:100,note:'自用'})).row
  const evidence=await save(a,8,{action:'attach',reference:own.id,payment:-1,files:[proof]})
  await save(a,9,{action:'void',reference:own.id,reason:'模拟误记'})
  for(let i=0;i<50;i++)await save(b,10+i,{action:'create',t:2+i%2,a:0,b:0,d:day,w:1})
  await restart()
  const revision=60
  for(const token of [a,b,viewer]){
    const info=await api('ledger/summary',token)
    assert.equal(info.entries,54)
    assert.equal(info.revision,revision)
    assert.equal(info.rows.length,50)
    assert.ok(info.rows.every(row=>row.t===2||row.t===3))
    assert.deepEqual(info.balances,[4000,7120])
    assert.deepEqual([info.dueIn,info.dueOut,info.unpriced,info.overpaid],[30300,245326,0,0])
    const report=await api('report',token,{revision,...period})
    assert.deepEqual(report,{revision,...period,openingMg:2000,closingMg:11120,weights:[10125,3005,25,25,0,1005,0],
      counts:[1,1,25,25,0,1,0],purchaseTotal:745327,saleTotal:80300,paid:500001,received:50000,unpriced:0,voided:1})
  }
  const item=await api('ledger/entry/60/'+own.i,a)
  assert.ok(item.row.voided)
  assert.equal((await api('originals/'+evidence.row.files[0].asset,b)).bytes,proof.bytes)
  await api('ledger/entry/59/0',a,undefined,409)
  await api('ledger/entry/60/54',a,undefined,404)
  const search=(where,status)=>api('search',a,{revision,...where},status)
  assert.deepEqual((await search({q:buy.id.toLowerCase()})).rows.map(r=>r.i),[0])
  assert.deepEqual((await search({q:'%'})).rows.map(r=>r.i),[0])
  assert.deepEqual((await search({q:'模拟甲'})).rows.map(r=>r.i),[0,1,2])
  assert.deepEqual((await search({card:1})).rows.map(r=>r.i),[0,1,2])
  assert.deepEqual((await search({q:'模拟甲',t:1,card:0})).rows,[move])
  assert.deepEqual((await search({status:'dueIn'})).rows.map(r=>r.id),[sale.id])
  assert.deepEqual((await search({status:'dueOut'})).rows.map(r=>r.id),[buy.id])
  assert.deepEqual((await search({status:'void'})).rows.map(r=>r.id),[own.id])
  const pages=[]
  let before
  do{
    const page=await search({limit:9,before,...period})
    pages.unshift(...page.rows)
    before=page.before
  }while(before)
  assert.deepEqual(pages,(await api('ledger',a)).rows)
  for(const where of [{status:'other'},{t:7},{card:9},{before:55},{from:'2026-02-29'},
    {limit:0},{limit:101},{q:''},{q:'\u0000'},{q:'模'.repeat(65)}])await search(where,400)
  for(const path of ['report','export','search']){
    await api(path,a,{...period,revision:59},409)
    await api(path,a,{from:'2026-02-20',to:day,revision},400)
  }
  for(const token of [viewer,b])await api('export',token,{...period,revision},403)
  const file=await api('export',a,{...period,revision})
  assert.equal(file.before,0)
  assert.equal(file.csv.split('\r\n').length,56)
  assert.match(file.csv,/10\.125,7453\.27,5000\.01/)
  assert.match(file.csv,/1\.005,803\.00,500\.00/)
  assert.doesNotMatch(file.csv,/模拟误记|复核|base64/)
  assert.equal((await admin.query('SELECT 1 FROM operation_receipts')).rowCount,60)
  assert.equal((await admin.query('SELECT 1 FROM ledger_events')).rowCount,60)
})

test('未定价、多付与跨期收付单独核对，报表与索引失败不能部分提交',pg,async t=>{
  const {account,api,setup,save,admin}=await tenant(t)
  const a=(await account()).token
  const directory=await setup(a)
  directory.names[1]='=测试,名称'
  await save(a,2,{action:'directory',directory,opening:[2000,0]})
  const purchase={action:'create',t:0,a:1,b:0,d:day,w:10}
  const first=(await save(a,3,purchase)).row
  await save(a,4,{...purchase,total:155,manual:true})
  const next='2026-01-03'
  const second=(await api('ledger/entry/5/1',a)).row
  const payment={amount:156,time:next+' 12:10',method:'微信',by:'模拟'}
  const operationId=id()
  const command={action:'payment',reference:second.id,payment,operationId}
  await admin.query('ALTER TABLE ledger_totals ADD CONSTRAINT test_failure CHECK(revision<>6)')
  await save(a,5,command,500)
  assert.equal((await api('ledger/summary',a)).dueOut,155)
  assert.equal((await admin.query('SELECT 1 FROM payment_facts')).rowCount,0)
  assert.equal((await api('ledger/entry/5/1',a)).row.pays.length,0)
  await api('operations/'+operationId,a,undefined,404)
  await admin.query('ALTER TABLE ledger_totals DROP CONSTRAINT test_failure')
  await save(a,5,command)
  await save(a,5,command)
  const info=await api('ledger/summary',a)
  assert.deepEqual([info.dueIn,info.dueOut,info.unpriced,info.overpaid],[0,0,1,1])
  assert.equal((await api('search',a,{revision:6,status:'unpriced'})).rows[0].id,first.id)
  const report=await api('report',a,{...period,revision:6})
  assert.equal(report.paid,0)
  assert.equal(report.unpriced,1)
  const later=await api('report',a,{from:next,to:next,revision:6})
  assert.equal(later.openingMg,2020)
  assert.equal(later.paid,156)
  assert.equal(later.purchaseTotal,0)
  const document=await api('export',a,{...period,revision:6})
  assert.ok(document.csv.includes('"'+"'"+'=测试,名称"'))
  assert.match(document.csv,/0\.010,1\.55,0\.00/)
  await save(a,6,{action:'void',reference:second.id,reason:'模拟误记'})
  assert.equal((await api('ledger/summary',a)).overpaid,0)
  assert.equal((await api('report',a,{from:next,to:next,revision:7})).paid,0)
  await admin.query('UPDATE ledger_totals SET revision=3')
  await api('ledger/summary',a,undefined,500)
  await api('report',a,{revision:7,...period},500)
  await save(a,7,purchase,500)
  assert.equal((await api('revision',a)).revision,7)
})

test('按版本查账期间可完成另一笔提交，返回的原单、结存及汇总不能混版',pg,async t=>{
  const {db,account,grant,api,setup,save}=await tenant(t)
  const a=(await account()).token,b=await grant(a,'同时记账','editor')
  await setup(a)
  await save(a,2,{action:'create',d:day,t:2,a:0,b:0,w:11})
  const database=db()
  const read=database.readTransaction.bind(database)
  let revision=3
  for(const [path,body] of [['ledger/summary'],['ledger/page/4/2/2'],['ledger/entry/5/0'],
    ['search',{revision:6}],['report',{...period,revision:7}],['export',{...period,revision:8}]]){
    const locked=Promise.withResolvers(),resume=Promise.withResolvers()
    const deadline=AbortSignal.timeout(8000)
    const timer=new Promise((_,reject)=>deadline.addEventListener('abort',()=>reject(Error('查询与提交互相阻塞'))))
    database.readTransaction=work=>read(async sql=>{
      const [level]=await sql('SELECT current_setting(\'transaction_isolation\') AS level')
      assert.equal(level.level,'repeatable read')
      const rows=Object.assign(async(text,...values)=>{
        const value=await sql(text,...values)
        if(text.includes('FROM company_book')){
          locked.resolve()
          await resume.promise
        }
        return value
      },sql)
      return work(rows)
    })
    const pending=api(path,a,body)
    try{
      await Promise.race([locked.promise,timer])
      await Promise.race([save(b,revision,{action:'create',d:day,t:2,a:0,b:0,w:11}),timer])
    }finally{
      resume.resolve()
      database.readTransaction=read
    }
    const result=await pending
    assert.equal(result.revision,revision)
    if(result.rows)assert.equal(result.rows.length,revision-2)
    if(result.row)assert.equal(result.row.w,11)
    if(result.balances)assert.deepEqual(result.balances,[2011,0])
    if(result.counts)assert.deepEqual([result.counts[2],result.openingMg,result.closingMg],[5,2000,2055])
    if(result.csv)assert.equal(result.csv.split('\n').length,8)
    if(path!=='ledger/summary')await api(path,a,body,409)
    revision++
  }
  const final=await api('ledger/summary',a)
  assert.deepEqual([final.revision,final.entries,...final.balances],[9,7,2077,0])
})

test('授权校验被并发撤销阻塞后必须重新验证，失效令牌得到 401',pg,async t=>{
  const {admin,send,account,setup}=await tenant(t)
  const a=(await account()).token
  await setup(a)
  await admin.query('BEGIN')
  let response
  try{
    await admin.query("UPDATE sessions SET expires=now()-interval '1 second'")
    response=send('report',a,{revision:2,...period})
    let waiting=false
    for(let attempt=0;!waiting&&attempt<250;attempt++){
      const result=await admin.query("SELECT EXISTS (SELECT 1 FROM pg_stat_activity a "+
        "WHERE pg_backend_pid()=ANY(pg_blocking_pids(a.pid))) AS waiting")
      waiting=result.rows[0].waiting
      if(!waiting)await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.ok(waiting,'授权应与撤销顺序执行')
    await admin.query('COMMIT')
  }catch(error){await admin.query('ROLLBACK');throw error}
  assert.equal((await response).status,401)
})

test('中文检索保留字符次序、非基本平面文字和特殊符号，改名后按当前名称查到旧单',pg,async t=>{
  const {account,api,setup,save,admin}=await tenant(t)
  const token=(await account()).token
  const directory=await setup(token)
  const notes=['归还金料','金料归还','金和料','🍀 甲号 AbC%_','年底账','账12345','套装 "样品" \\']
  let revision=2
  const docs=[]
  for(const note of notes){
    const {row}=await save(token,revision++,{action:'create',d:day,t:0,a:1,b:0,w:11,note})
    docs.push(row)
  }
  const find=async(q,options={})=>(await api('search',token,{revision,q,...options})).rows.map(r=>r.i)
  for(const [q,wanted] of [['料金',[]],['还金',[0]],['归还',[0,1]],['料',[0,1,2]],
      ['金料',[0,1]],['金料归还',[1]],['🍀 甲',[3]],['abc%_',[3]],['%_',[3]],['12345',[5]],
      ['\\',[6]],['"样品"',[6]],[docs.at(-1).id.toLowerCase(),[6]],['未出现',[]]]){
    assert.deepEqual(await find(q),wanted)
  }
  assert.deepEqual(await find('料',{limit:1,before:2}),[1])
  assert.deepEqual(await find('料',{limit:1,before:1}),[0])
  assert.deepEqual(await find('模拟甲'),docs.map(row=>row.i))
  directory.names[1]='供应乙'
  await save(token,revision++,{action:'directory',opening:[2000,0],directory})
  assert.deepEqual(await find('模拟甲'),[])
  assert.deepEqual(await find('供应乙'),docs.map(row=>row.i))
  await api('search',token,{revision,q:'\ud800'},400)
  const {rowCount}=await admin.query('SELECT * FROM entry_terms')
  assert.equal(rowCount,notes.length)
  await admin.query('ALTER TABLE entry_terms ADD CONSTRAINT failed_terms CHECK (seq<>7)')
  await save(token,revision,{action:'create',d:day,t:2,a:0,b:0,w:15},500)
  assert.equal((await api('ledger/summary',token)).revision,revision)
  for(const table of ['entry_terms','entry_facts','entries'])
    assert.equal((await admin.query('SELECT 1 FROM '+table)).rowCount,notes.length)
})

test('多笔跨日收付款、整单作废和查询投影回滚逐日对照完整原单',pg,async t=>{
  const {account,api,setup,save,admin,schema}=await tenant(t)
  const {verifyLedger}=require('../dist/server/db/verify.js')
  const {versions}=require('../dist/server/db/history.js')
  const token=(await account()).token
  await setup(token)
  const periods=['2025-12-29','2025-12-30','2025-12-31','2026-01-01','2026-01-02']
  let revision=2
  const submit=async data=>(await save(token,revision++,data)).row
  const purchase=await submit({action:'create',d:periods[1],t:0,a:1,b:0,w:110,total:933})
  const sale=await submit({action:'create',d:periods[1],t:5,a:0,b:0,buyer:1,w:11,total:140})
  const unpriced=await submit({action:'create',d:periods[2],t:0,a:1,b:0,w:112})
  for(const [doc,lines] of [[purchase,[[0,101],[1,20],[2,301],[2,400],[4,111]]],
    [sale,[[2,119],[4,21]]]]){
    for(const [date,amount] of lines){
      const method=doc.t===0?{method:'现金'}:{to:'现金'}
      await submit({action:'payment',reference:doc.id,payment:{amount,by:'经办甲',...method,time:periods[date]+' 09:00'}})
    }
  }
  async function verify(){
    const {rows}=await api('ledger',token)
    for(let i=0;i<periods.length;i++)for(const to of periods.slice(i)){
      const from=periods[i]
      const r=await api('report',token,{revision,from,to})
      const during=d=>from<=d&&d<=to
      const active=rows.filter(e=>!e.voided)
      const sum=(items,f)=>items.reduce((a,b)=>a+f(b),0)
      const net=e=>e.t===0?e.w:-e.w
      assert.equal(r.openingMg,2000+sum(active.filter(e=>e.d<from),net))
      assert.equal(r.closingMg,2000+sum(active.filter(e=>e.d<=to),net))
      assert.equal(r.voided,rows.filter(e=>e.voided&&during(e.d)).length)
      assert.equal(r.unpriced,active.filter(e=>e.total===null&&during(e.d)).length)
      for(const kind of [0,5]){
        const type=active.filter(e=>e.t===kind)
        const booked=type.filter(e=>during(e.d))
        const paid=type.flatMap(e=>e.pays).filter(p=>during(p.time.slice(0,10)))
        assert.equal(r.counts[kind],booked.length)
        assert.equal(r.weights[kind],sum(booked,e=>e.w))
        assert.equal(kind===0?r.purchaseTotal:r.saleTotal,sum(booked,e=>e.total??0))
        assert.equal(kind===0?r.paid:r.received,sum(paid,p=>p.amount))
      }
    }
    assert.deepEqual(await verifyLedger(admin,schema,versions.length),{revision,entries:3})
  }
  await verify()
  const cancel=row=>({action:'void',reference:row.id,reason:'模拟误记'})
  await admin.query("ALTER TABLE daily_facts ADD CONSTRAINT failed_void CHECK(day<>'2025-12-31' OR kind<>0 OR settled>0)")
  await save(token,revision,cancel(purchase),500)
  await verify()
  await admin.query('ALTER TABLE daily_facts DROP CONSTRAINT failed_void')
  for(const row of [purchase,sale,unpriced]){
    await submit(cancel(row))
    await verify()
  }
})
