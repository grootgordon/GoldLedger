const {test}=require('node:test')
const assert=require('node:assert/strict')
const {tenant,proof,day,id}=require('./tenant.cjs')

test('按版本重放，识别业务、回执、经办记录、汇总、会话、档案与凭证损坏',{skip:!process.env.GOLD_PG_TEST},async t=>{
  const {verifyLedger}=require('../dist/server/db/verify.js')
  const {versions}=require('../dist/server/db/history.js')
  const {account,setup,api,save,admin,schema}=await tenant(t)
  const {token}=await account()
  const original=await setup(token)
  const purchase={action:'create',t:0,a:1,b:0,d:day,w:1200,price:560.125,direct:true}
  const reference=(await save(token,2,purchase)).row.id
  const payment={by:'经办甲',amount:102,time:day+' 14:00',method:'现金'}
  await save(token,3,{action:'payment',reference,payment})
  await save(token,4,{action:'attach',reference,payment:0,files:[proof,proof]})
  await save(token,5,{action:'create',t:1,a:0,b:1,d:day,w:20})
  await save(token,6,{action:'payment',reference,payment:{...payment,amount:127}})
  await save(token,7,{action:'attach',reference,payment:-1,files:[proof]})
  await save(token,8,{action:'void',reference,reason:'模拟作废'})
  const directory=structuredClone(original)
  directory.names.push('往来乙')
  directory.profiles.push({stock:false,type:'个人'})
  directory.links.push([])
  await save(token,9,{action:'directory',directory,opening:[2000,0,0]})
  await save(token,10,{action:'create',a:1,b:1,buyer:2,t:5,w:700,manual:true,total:15850,d:day})
  await api('operations/'+id()+'/resolve',token,{revision:11})
  const audit=()=>verifyLedger(admin,schema,versions.length)
  const expected={revision:11,entries:3}
  assert.deepEqual(await audit(),expected)
  const cases=[
    "UPDATE ledger_events SET reference=NULL WHERE revision=3",
    "UPDATE ledger_events SET action='void' WHERE revision=6",
    "UPDATE operation_receipts SET result=jsonb_set(result,'{row,a}','0') WHERE revision=3",
    "UPDATE operation_receipts SET result=jsonb_set(result,'{balances,0}','999') WHERE revision=5",
    "UPDATE operation_receipts SET result=jsonb_set(result,'{row,pays,0,amount}','101') WHERE revision=5",
    "UPDATE operation_receipts SET result=NULL WHERE revision=4",
    "UPDATE operation_receipts SET request_hash='invalid' WHERE revision=3",
    "UPDATE device_sessions SET device='未知'",
    "UPDATE operators SET verifier=decode('00','hex')",
    "UPDATE security_events SET actor_id=99999",
    "UPDATE cancelled_operations SET revision=99999",
    "UPDATE cancelled_operations SET operation_id=(SELECT operation_id FROM operation_receipts LIMIT 1)",
    "UPDATE company_book SET directory=jsonb_set(directory,'{archived}','[8]')",
    "UPDATE company_book SET directory=jsonb_set(directory,'{links,0}','[1]')",
    "UPDATE company_book SET directory=jsonb_set(directory,'{profiles,0,stock}','false')",
    "UPDATE company_book SET balances=jsonb_set(balances,'{0}','501')",
    "UPDATE entries SET document=jsonb_set(document,'{pays,0,time}','\"2026-01-02 25:00\"') WHERE seq=0",
    "UPDATE entries SET document=jsonb_set(document,'{logs,0,0}','\"经办人被改写\"') WHERE seq=1",
    "UPDATE entries SET document=jsonb_set(document,'{files,0,parts}','42') WHERE seq=0",
    "UPDATE entries SET document=jsonb_set(document,'{price}','99.01234') WHERE seq=0",
    "UPDATE entries SET document=jsonb_set(document,'{direct}','true') WHERE seq=2",
    "UPDATE entry_facts SET voided=NOT voided WHERE seq=0",
    "UPDATE entry_facts SET note='改写' WHERE seq=1",
    "UPDATE ledger_totals SET due_in=0",
    "UPDATE daily_facts SET settled=settled+1",
    "UPDATE daily_facts SET weight=weight+1",
    "UPDATE daily_facts SET void_count=void_count+1",
    "DELETE FROM daily_facts",
    "UPDATE entry_terms SET terms=ARRAY['错'] WHERE seq=0",
    "DELETE FROM entry_terms WHERE seq=1",
    "INSERT INTO entry_terms VALUES(10001,ARRAY['错'])",
    "DELETE FROM payment_facts WHERE line=1",
    "DELETE FROM original_checks",
    "UPDATE originals SET payload=set_byte(payload,23,42)",
    "UPDATE originals SET seq=2",
    "INSERT INTO original_checks SELECT repeat('b',32),size,digest FROM original_checks LIMIT 1"
  ]
  for(const [n,command] of cases.entries()){
    await admin.query('BEGIN')
    try{
      const outcome=await admin.query(command)
      assert.ok(outcome.rowCount>0,'应执行第 '+(n+1)+' 组变更')
      await assert.rejects(audit(),undefined,'应拒绝第 '+(n+1)+' 组变更')
    }finally{await admin.query('ROLLBACK')}
  }
  await admin.query("UPDATE operation_receipts SET result=NULL,expires=now()-interval '1 minute' WHERE revision=3")
  assert.deepEqual(await audit(),expected)
  await admin.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try{
    assert.deepEqual(await audit(),expected)
    await save(token,11,{action:'create',t:3,a:0,b:0,w:10,d:day})
    assert.deepEqual(await audit(),expected)
  }finally{await admin.query('ROLLBACK')}
  assert.deepEqual(await audit(),{revision:12,entries:4})
})

test('批量停用多张长名称存料卡保留整条记录，核账和后续记账不丢档案',{skip:!process.env.GOLD_PG_TEST},async t=>{
  const {verifyLedger}=require('../dist/server/db/verify.js')
  const {versions}=require('../dist/server/db/history.js')
  const {account,setup,api,save,admin,schema}=await tenant(t)
  const {token}=await account()
  const directory=await setup(token)
  const opening=[2000,0]
  const changed=[]
  let revision=2
  const update=async()=>{
    const result=await save(token,revision,{action:'directory',directory,opening})
    assert.equal(result.revision,++revision)
    return result
  }
  for(let n=0;n<80;n++){
    const name='合成'+String(n).padStart(2,'0')+'甲'.repeat(44)
    changed.push(directory.names.length)
    directory.names.push(name)
    directory.profiles.push({stock:true,type:'公司'})
    directory.links.push([])
    opening.push(0)
    await update()
  }
  directory.archived=changed
  const disabled=await update()
  const line=disabled.directory.log.at(-1)
  assert.ok(line.length>4096)
  for(const i of changed)assert.ok(line.includes('停用 '+directory.names[i]))
  const audit=()=>verifyLedger(admin,schema,versions.length)
  assert.deepEqual(await audit(),{entries:0,revision})
  await admin.query('BEGIN')
  try{
    await admin.query("UPDATE company_book SET directory=jsonb_set(directory,'{log,-1}',to_jsonb(replace(directory->'log'->>-1,'停用','恢复')))")
    await assert.rejects(audit(),/回执/)
  }finally{await admin.query('ROLLBACK')}
  const names=directory.names.slice(0,2)
  const receipt=await save(token,revision,{action:'create',t:2,a:0,b:0,d:day,w:100})
  assert.equal(receipt.revision,++revision)
  const page=await api('ledger/summary',token)
  assert.deepEqual(page.directory,disabled.directory)
  assert.deepEqual(page.opening,opening)
  assert.deepEqual(page.directory.names.slice(0,2),names)
  assert.equal(page.balances[0],2100)
  assert.deepEqual(await audit(),{entries:1,revision})
  await admin.query('BEGIN')
  try{
    await admin.query("UPDATE company_book SET directory=jsonb_set(directory,'{log,0}',to_jsonb((directory->'log'->>0)||repeat('X',6000)))")
    await assert.rejects(audit())
  }finally{await admin.query('ROLLBACK')}
  assert.deepEqual(await audit(),{entries:1,revision})
})
