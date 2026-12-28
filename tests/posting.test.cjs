// One isolated database for both versions of the same contention scenario.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {tenant,id,day,proof}=require('./tenant.cjs')
const pg={skip:!process.env.GOLD_PG_TEST}
const deposit=w=>({operationId:id(),action:'create',t:2,a:0,b:0,d:day,w,
  scope:{names:['本店库存','本店库存']}})
const post=(lab,token,cmd,status=200)=>lab.api('ledger',token,cmd,status)
const audit=async lab=>{
  const {verifyLedger}=require('../dist/server/db/verify.js')
  const {versions}=require('../dist/server/db/history.js')
  await verifyLedger(lab.admin,lab.schema,versions.length)
  const result=await lab.admin.query("SELECT count(*) FROM pg_constraint WHERE contype='f' AND connamespace=current_schema()::regnamespace")
  assert.equal(result.rows[0].count,'0')
}

test('3、10、20、50 个身份在同一时刻各自入账，重放后全账、原单、回执和结存一致',pg,async t=>{
  const lab=await tenant(t)
  const {token}=await lab.account()
  await lab.setup(token)
  const users=[]
  for(let i=0;i<50;i++)users.push((await lab.account('模拟员'+i,'editor')).token)
  const state=()=>lab.api('ledger/summary',token)
  let mg=2000,count=0
  for(const people of [3,10,20,50]){
    const {revision}=await state()
    const writers=users.slice(0,people)
    const old=writers.map((_,i)=>{const {scope,...command}=deposit(10+i);return {...command,revision}})
    const legacy=await Promise.all(writers.map((who,i)=>lab.send('ledger',who,old[i])))
    assert.equal(legacy.filter(r=>r.ok).length,1)
    assert.equal(legacy.filter(r=>r.status===409).length,people-1)
    mg+=old[legacy.findIndex(r=>r.ok)].w
    count++
    await Promise.all(legacy.map(r=>r.arrayBuffer()))
    const base=await state()
    const batch=writers.map((_,i)=>deposit(120+i))
    const start=performance.now()
    const arrivals=[]
    const responses=await Promise.all(writers.map(async(who,i)=>{
      const r=await lab.send('ledger',who,batch[i])
      const data=await r.text()
      arrivals.push(performance.now()-start)
      return {status:r.status,data}
    }))
    const successes=responses.filter(r=>r.status===200).length
    arrivals.sort((a,b)=>a-b)
    t.diagnostic(String(people)+' 人，旧协议首次 1，独立提交首次 '+successes+'，P95 '+
      arrivals[Math.ceil(people*.95)-1].toFixed(1)+' ms，最慢 '+arrivals.at(-1).toFixed(1)+' ms')
    assert.equal(successes,people)
    const results=responses.map(row=>JSON.parse(row.data))
    for(const [i,r] of results.entries()){
      assert.equal(r.operationId,batch[i].operationId)
      assert.equal(r.row.w,batch[i].w)
    }
    const repeated=await Promise.all(writers.map((who,i)=>post(lab,who,batch[i])))
    assert.deepEqual(repeated,results)
    for(const r of results.sort((a,b)=>a.revision-b.revision)){
      assert.equal(r.before.entries,count)
      assert.deepEqual(r.before.balances,[mg,0])
      assert.equal(r.before.revision+1,r.revision)
      mg+=r.row.w
      assert.equal(r.row.i,count++)
      assert.equal(r.revision,count+2)
      assert.deepEqual(r.balances,[mg,0])
    }
    const final=await state()
    assert.equal(final.revision,base.revision+people)
    assert.deepEqual([final.entries,...final.balances],[count,mg,0])
    await audit(lab)
  }
  const check=await lab.admin.query('SELECT count(*)::int AS rows, count(DISTINCT operator_id)::int AS members FROM operation_receipts')
  assert.deepEqual(check.rows[0],{rows:count+2,members:51})
})

async function conflict(lab,token,cmd,expected){
  const r=await lab.send('ledger',token,cmd)
  assert.equal(r.status,409)
  assert.deepEqual(await r.json(),expected)
}
const local=['本店库存','本店库存']
const saleNames=[...local,'模拟甲']
const collection=(reference,changes,amount)=>({operationId:id(),action:'payment',reference,
  payment:{by:'模拟收款',amount,time:day+' 12:30',to:'现金'},scope:{changes,names:saleNames}})

test('对同一原单并发收款、补图和作废，超出余款有明示，完整记录可核对',pg,async t=>{
  const lab=await tenant(t)
  const a=(await lab.account()).token,b=(await lab.account('管理乙')).token
  await lab.setup(a)
  const sale={...deposit(300),t:5,buyer:1,total:10000,manual:true,scope:{names:saleNames,debit:2000}}
  const {row}=await post(lab,a,sale)
  const reference=row.id
  const pair=await Promise.all([a,b].map(token=>lab.send('ledger',token,collection(reference,1,5800))))
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409])
  assert.deepEqual(await pair.find(r=>!r.ok).json(),{issue:'remaining',remaining:4200})
  const result=await pair.find(r=>r.ok).json()
  assert.equal(result.row.pays.length,1)
  const attachment={action:'attach',reference,payment:-1,files:[proof],operationId:id(),scope:{names:saleNames,changes:1}}
  await conflict(lab,b,attachment,{issue:'changed'})
  assert.equal((await lab.admin.query('SELECT count(*) AS n FROM originals')).rows[0].n,'0')
  await conflict(lab,a,collection(reference,1,50),{issue:'changed'})
  await post(lab,b,collection(reference,2,4200))
  await conflict(lab,a,collection(reference,3,1),{issue:'remaining',remaining:0})
  await post(lab,a,{...attachment,scope:{names:saleNames,changes:3}})
  const cancel=()=>({operationId:id(),action:'void',reference,reason:'模拟作废',scope:{changes:4,names:saleNames}})
  const voids=await Promise.all([a,b].map(token=>lab.send('ledger',token,cancel())))
  assert.deepEqual(voids.map(r=>r.status).sort(),[200,409])
  assert.deepEqual(await voids.find(r=>!r.ok).json(),{issue:'voided'})
  const saved=await voids.find(r=>r.ok).json()
  assert.equal(saved.row.files.length,1)
  assert.equal(saved.row.pays.length,2)
  assert.deepEqual(saved.balances,[2000,0])
  await conflict(lab,b,collection(reference,4,4200),{issue:'voided'})
  assert.deepEqual((await post(lab,a,sale)).row,row)
  await audit(lab)
})

test('仅核对有关的卡和原单，迟到的成功回执与停止竞态，不可更改或复用',pg,async t=>{
  const lab=await tenant(t)
  const {token}=await lab.account()
  const other=(await lab.account('操作乙','editor')).token
  const directory=await lab.setup(token)
  const transfer={...deposit(400),t:1,b:1,scope:{names:['本店库存','模拟甲'],debit:2000}}
  const pending=deposit(10)
  const observed=2
  await post(lab,other,deposit(65))
  await conflict(lab,token,transfer,{issue:'weight'})
  directory.names[1]='模拟更名'
  await lab.save(token,3,{action:'directory',directory,opening:[2000,0]})
  await conflict(lab,token,transfer,{issue:'party'})
  directory.archived=[1]
  await lab.save(token,4,{action:'directory',directory,opening:[2000,0]})
  await conflict(lab,token,{...transfer,scope:{names:directory.names,debit:2065}},{issue:'party'})
  const posted=await post(lab,token,pending)
  assert.equal(posted.before.revision,5)
  assert.equal(posted.before.entries,1)
  await post(lab,other,deposit(25))
  const resolve=(request,revision)=>lab.api('operations/'+request.operationId+'/resolve',token,{revision})
  assert.deepEqual(await resolve(pending,observed),{state:'confirmed',result:posted})
  await post(lab,token,{...pending,w:11},409)
  await post(lab,other,pending,404)
  await post(lab,token,{...deposit(42),revision:7},422)
  await post(lab,token,{...deposit(42),operationId:undefined},422)
  await post(lab,token,{...deposit(42),scope:{}},422)
  await lab.admin.query("ALTER TABLE operation_receipts ADD CONSTRAINT test_fail CHECK (revision<>8)")
  const recover=deposit(4)
  await post(lab,token,recover,500)
  assert.equal((await lab.api('ledger/summary',token)).revision,7)
  await lab.admin.query("ALTER TABLE operation_receipts DROP CONSTRAINT test_fail")
  await post(lab,token,recover)
  for(let i=0;i<5;i++){
    const request=deposit(15)
    const [r,outcome]=await Promise.all([lab.send('ledger',token,request),resolve(request,observed)])
    if(outcome.state==='cancelled'){
      assert.equal(r.status,409)
      await post(lab,token,request,409)
    }else{
      assert.equal(r.status,200)
      assert.deepEqual(await r.json(),outcome.result)
    }
  }
  await audit(lab)
  for(const [key,value] of [['before,revision','3'],['before,entries','0'],['before,balances,0','0'],['operationId','"wrong"']]){
    await lab.admin.query('BEGIN')
    try{
      await lab.admin.query("UPDATE operation_receipts SET result=jsonb_set(result,$1,$2::jsonb) WHERE revision=6",[key.split(','),value])
      await assert.rejects(audit(lab))
    }finally{await lab.admin.query('ROLLBACK')}
  }
  await audit(lab)
})
