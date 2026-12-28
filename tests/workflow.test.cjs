const {test}=require('node:test')
const assert=require('node:assert/strict')
const {tenant,id,day,proof}=require('./tenant.cjs')
const pg={skip:!process.env.GOLD_PG_TEST}
const card='本店库存',partner='模拟甲'
const deposit=(mode='direct',w=25)=>({operationId:id(),action:'create',t:2,a:0,b:0,d:day,w,
  scope:{names:[card,card],mode}})
const decision=(action,number,reason)=>({operationId:id(),action,number,reason})
async function setup(t){
  const lab=await tenant(t)
  const owner=(await lab.account()).token
  const member=await lab.account('经办甲','editor')
  const writer=member.token
  await lab.setup(owner)
  const {api,admin,schema}=lab
  const send=(cmd,code=200,token=writer)=>api('ledger',token,cmd,code)
  const act=(cmd,code=200,token=owner)=>api('workflow',token,cmd,code)
  const list=(token=owner,history=false,before=0)=>api('workflow/'+(history?'history':'open')+'/'+before,token)
  const policy=(mode,previous='direct')=>({operationId:id(),action:'policy',member:member.operator,mode,previous})
  const book=(token=owner)=>api('ledger/summary',token)
  const audit=async()=>{
    const {verifyLedger}=require('../dist/server/db/verify.js')
    const {versions}=require('../dist/server/db/history.js')
    return verifyLedger(admin,schema,versions.length)
  }
  return {...lab,member,writer,owner,sendOrder:send,act,list,policy,book,audit}
}

test('按成员授权，旧客户端不能绕过审批，待审核不占流水，两名管理者只有一次通过',pg,async t=>{
  const lab=await setup(t)
  const {member,writer,owner,sendOrder,act,list,policy,book,audit}=lab
  const manager=(await lab.account('管理乙')).token
  const peer=(await lab.account('经办乙','editor')).token
  const viewer=(await lab.account('查账人','viewer')).token
  assert.equal((await book(writer)).postingMode,'direct')
  assert.equal((await list()).members.find(m=>m.id===member.operator).mode,'direct')
  await lab.api('workflow',viewer,undefined,403)
  const change=policy('approval')
  await act(change,403,writer)
  await act(change,403,viewer)
  await act(change)
  await act(change)
  await act({...change,mode:'review'},409)
  await act(policy('review'),409)
  assert.equal((await book(writer)).postingMode,'approval')
  assert.equal((await book(peer)).postingMode,'direct')
  await sendOrder(deposit(),409)
  const {scope,...old}=deposit()
  await sendOrder({...old,revision:2},409)
  await sendOrder({...old,operationId:undefined,revision:2},409)
  await sendOrder({...deposit('approval'),files:[proof]},422)
  await sendOrder({...deposit('approval'),w:1.2},422)
  const command=deposit('approval',230)
  const previous=await book()
  const ack=await sendOrder(command)
  assert.equal(ack.ticket.state,'pending')
  assert.equal(ack.operationId,command.operationId)
  assert.equal(ack.row,undefined)
  assert.deepEqual(ack.balances,[])
  assert.equal(previous.workOpen,false)
  assert.deepEqual(await book(),{...previous,workOpen:true})
  assert.deepEqual(await sendOrder(command),ack)
  await sendOrder({...command,w:10},409)
  const path='operations/'+command.operationId
  await lab.api(path,peer,undefined,404)
  assert.deepEqual(await lab.api(path+'/resolve',writer,{revision:2}),{state:'confirmed',result:ack})
  const n=ack.ticket.number
  const first=(await list()).items[0]
  assert.equal(first.number,n)
  assert.equal(first.w,230)
  assert.equal(first.reference,null)
  assert.equal(first.member,member.username)
  assert.equal(JSON.stringify(first).includes(command.operationId),false)
  assert.deepEqual((await list(peer)).items,[])
  assert.deepEqual((await list(writer)).members,[])
  await act(decision('approve',n),403,writer)
  await act(decision('withdraw',n),404,peer)
  await act({...decision('approve',n),w:900},422)
  await act(decision('review',n),409)
  await sendOrder(deposit('direct',22),200,peer)
  await act(policy('direct','approval'))
  const tasks=[owner,manager].map(token=>({token,command:decision('approve',n)}))
  const results=await Promise.all(tasks.map(item=>lab.send('workflow',item.token,item.command)))
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const winner=tasks[results.findIndex(r=>r.ok)]
  assert.deepEqual(await act(winner.command,200,winner.token),{ok:true})
  await act(decision('approve',n),409)
  await act(decision('withdraw',n),409,writer)
  const posted=await lab.api(path,writer)
  assert.equal(posted.ticket.state,'approved')
  assert.equal(posted.row.i,1)
  assert.equal(posted.row.w,230)
  assert.equal(posted.row.logs[0][0],member.username)
  assert.deepEqual(posted.balances,[2252,0])
  assert.deepEqual(await sendOrder(command),posted)
  assert.deepEqual(await lab.api(path+'/resolve',writer,{revision:2}),{state:'confirmed',result:posted})
  assert.deepEqual((await list()).items,[])
  const history=(await list(writer,true)).items
  assert.equal(history.length,1)
  assert.equal(history[0].reference,posted.row.id)
  assert.ok(history[0].by&&history[0].decided)
  assert.deepEqual(await audit(),{revision:4,entries:2})
})

test('先入账后复核，作废保留原单和凭证，复核不能重复或再次影响结存',pg,async t=>{
  const {owner,writer,sendOrder,act,list,policy,book,audit}=await setup(t)
  await act(policy('review'))
  const command={...deposit('review',1000),t:0,a:1,scope:{names:[partner,card],mode:'review'},price:686.356}
  const posted=await sendOrder(command)
  assert.equal(posted.ticket.state,'reviewing')
  assert.equal(posted.row.total,68636)
  assert.equal((await book()).dueOut,68636)
  const n=posted.ticket.number
  assert.equal((await list()).items[0].total,68636)
  await act(decision('approve',n),409)
  await act(decision('review',n),403,writer)
  const confirmed=decision('review',n)
  await act(confirmed)
  await act(confirmed)
  await act(decision('review',n),409)
  assert.deepEqual(await sendOrder(command),posted)
  assert.equal((await book()).revision,3)
  assert.equal((await list(writer,true)).items[0].state,'reviewed')
  const reference=posted.row.id
  const payment={operationId:id(),action:'payment',reference,scope:{names:[partner,card],mode:'review',changes:1},
    payment:{amount:16606,time:day+' 11:00',by:'模拟经手',from:'模拟甲方标记',to:'模拟乙方标记'}}
  const collection=await sendOrder(payment)
  assert.equal((await book()).dueOut,52030)
  assert.equal(collection.row.pays[0].from,undefined)
  assert.equal((await list()).items[0].from,payment.payment.from)
  assert.equal((await list(writer)).items[0].from,undefined)
  assert.equal((await list(writer)).items[0].amount,payment.payment.amount)
  await sendOrder({operationId:id(),action:'attach',reference,payment:0,files:[proof],scope:{names:[partner,card],changes:2}})
  const cancel={operationId:id(),action:'void',reference,reason:'模拟作废',scope:{names:[partner,card],changes:3}}
  await sendOrder(cancel,403)
  const cancelled=await sendOrder(cancel,200,owner)
  assert.equal(cancelled.row.pays[0].files.length,1)
  assert.equal((await book()).dueOut,0)
  await act(decision('review',collection.ticket.number),409)
  assert.deepEqual((await list()).items,[])
  const history=(await list(owner,true)).items
  assert.equal(history.length,2)
  assert.ok(history.every(e=>e.voided))
  assert.deepEqual(await audit(),{revision:6,entries:1})
})

test('撤回、驳回和通过互斥，审核按最新收款余款和人员状态重验，失败回滚',pg,async t=>{
  const lab=await setup(t)
  const {member,owner,writer,sendOrder,act,list,policy,book,admin,audit}=lab
  await act(policy('approval'))
  const first=deposit('approval'),second=deposit('approval')
  const one=(await sendOrder(first)).ticket.number
  const two=(await sendOrder(second)).ticket.number
  await act(decision('reject',one,'  '),422)
  await act(decision('reject',one,'请核对单据日期'))
  await act(decision('withdraw',two),200,writer)
  assert.equal((await sendOrder(first)).ticket.state,'rejected')
  assert.equal((await sendOrder(second)).ticket.state,'withdrawn')
  assert.equal((await list(writer,true)).items.find(v=>v.number===one).reason,'请核对单据日期')
  await act(decision('approve',two),409)
  const race=(await sendOrder(deposit('approval'))).ticket.number
  const results=await Promise.all([lab.send('workflow',writer,decision('withdraw',race)),
    lab.send('workflow',owner,decision('reject',race,'请重新核实'))])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  assert.equal((await book()).revision,2)
  const names=[card,card,partner]
  const sale=await sendOrder({...deposit('direct',400),t:5,buyer:1,manual:true,total:5000,scope:{names,debit:2000}},200,owner)
  const receipt={operationId:id(),action:'payment',reference:sale.row.id,scope:{names,mode:'approval',changes:1},
    payment:{amount:4000,time:day+' 14:00',by:'模拟经办',to:'现金'}}
  const awaiting=(await sendOrder(receipt)).ticket.number
  assert.equal((await book()).dueIn,5000)
  const preview=(await list(writer)).items[0]
  assert.equal(preview.afterDue,1000)
  assert.equal(preview.afterDebit,undefined)
  for(const key of ['settled','original','eligible','changes','paid','pays','logs','scope'])assert.ok(!(key in preview))
  await sendOrder({...receipt,operationId:id(),scope:{names,changes:1}},200,owner)
  const changed=(await list()).items[0]
  assert.equal(changed.blocked,'remaining')
  assert.equal(changed.remaining,1000)
  assert.equal(changed.afterDue,undefined)
  const response=await lab.send('workflow',owner,decision('approve',awaiting))
  assert.equal(response.status,409)
  assert.deepEqual(await response.json(),{issue:'remaining',remaining:1000})
  await act(decision('reject',awaiting,'已登记部分收款'))
  const right=(await sendOrder({...receipt,operationId:id(),payment:{...receipt.payment,amount:1000},
    scope:{names,mode:'approval',changes:2}})).ticket.number
  assert.equal((await list()).items[0].afterDue,0)
  const approve=decision('approve',right)
  await admin.query("ALTER TABLE posting_events ADD CONSTRAINT test_failure CHECK (action<>'approve')")
  await act(approve,500)
  assert.equal((await book()).dueIn,1000)
  assert.equal((await list()).items[0].state,'pending')
  await admin.query('ALTER TABLE posting_events DROP CONSTRAINT test_failure')
  await act(approve)
  assert.equal((await book()).dueIn,0)
  const blocked=(await sendOrder(deposit('approval'))).ticket.number
  await lab.manage('access',{id:member.operator,enabled:false})
  assert.equal((await list()).items[0].blocked,'member')
  await act(decision('approve',blocked),409)
  await act(decision('reject',blocked,'提交人停用'))
  assert.equal((await book()).entries,1)
  assert.deepEqual(await audit(),{revision:5,entries:1})
})

test('跨页待审清单按提交人隔离，批量处理时不漏单，处理记录和策略不与账务操作共用标识',pg,async t=>{
  const lab=await setup(t)
  const {admin,writer,owner,member,sendOrder,act,list,book,policy,audit}=lab
  const other=(await lab.account('经办乙','editor')).token
  const configure=policy('approval')
  await act(configure)
  await sendOrder({...deposit('approval'),operationId:configure.operationId},404)
  await sendOrder({...deposit(),operationId:configure.operationId},409,owner)
  const acks=await Promise.all(Array.from({length:45},(_,i)=>sendOrder(deposit('approval',i+1))))
  const ids=acks.map(v=>v.ticket.number).sort((a,b)=>b-a)
  assert.equal(new Set(ids).size,45)
  const first=await list()
  assert.deepEqual(first.items.map(r=>r.number),ids.slice(0,40))
  assert.equal(first.next,ids[39])
  assert.equal(first.members.find(v=>v.id===member.operator).mode,'approval')
  assert.equal((await list(other)).items.length,0)
  await act(decision('withdraw',ids[0]),200,writer)
  await act(decision('reject',ids[39],'请更正日期'))
  const extra=await sendOrder(deposit('approval'))
  const last=await list(writer,false,first.next)
  assert.equal(last.next,null)
  assert.deepEqual(last.items.map(r=>r.number),ids.slice(40))
  assert.deepEqual((await list(owner,false,first.next)).members,[])
  assert.equal((await list(writer,true)).items[0].number,extra.ticket.number)
  assert.equal((await book()).entries,0)
  const approval=decision('approve',ids[1])
  await act({...approval,operationId:acks[0].operationId},409)
  await act({...approval,member:member.operator},422)
  await act({...approval,reason:'多余字段'},422)
  await act({...decision('reject',ids[1],'请核对\n日期')},422)
  await act(decision('reject',ids[1],'甲'.repeat(201)),422)
  const stopped=id()
  await lab.api('operations/'+stopped+'/resolve',owner,{revision:2})
  await act({...approval,operationId:stopped},409)
  await act(approval)
  await lab.api('operations/'+approval.operationId+'/resolve',owner,{revision:2},409)
  await lab.api('workflow/history/2147483648',owner,undefined,422)
  assert.equal((await book()).revision,3)
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_constraint WHERE contype='f' AND connamespace=current_schema()::regnamespace")).rows[0].n,0)
  assert.deepEqual(await audit(),{entries:1,revision:3})
})

test('核账拒绝篡改单据、失效操作、孤立审批、缺失单据和不连贯的授权记录，每次故障均回滚',pg,async t=>{
  const {admin,sendOrder,act,policy,audit}=await setup(t)
  await act(policy('approval'))
  const posted=await sendOrder(deposit('approval'))
  const rejected=await sendOrder(deposit('approval'))
  await sendOrder(deposit('approval'))
  await act(decision('approve',posted.ticket.number))
  await act(decision('reject',rejected.ticket.number,'请核对'))
  await act(policy('review','approval'))
  await sendOrder(deposit('review'))
  await act(policy('direct','review'))
  await sendOrder(deposit())
  const expected={revision:5,entries:3}
  assert.deepEqual(await audit(),expected)
  const mutations=[
    "UPDATE posting_documents SET command=jsonb_set(command,'{w}','75') WHERE state='pending'",
    "UPDATE posting_documents SET command=jsonb_set(command,'{w}','45') WHERE state='approved'",
    "UPDATE posting_documents SET request_hash=repeat('0',64) WHERE state='pending'",
    "UPDATE posting_events SET reason='更改原因' WHERE action='reject'",
    "UPDATE posting_events SET actor_id=2147483647 WHERE action='approve'",
    "UPDATE posting_events SET member_id=2147483647 WHERE action='approve'",
    "DELETE FROM posting_events WHERE action='approve'",
    "UPDATE posting_events SET document_id=2147483647 WHERE action='reject'",
    "UPDATE posting_events SET previous='direct' WHERE mode='review' AND action='policy'",
    "UPDATE posting_policies SET mode='approval'",
    "DELETE FROM posting_policies",
    "DELETE FROM posting_documents WHERE mode='direct'",
    "UPDATE posting_documents SET operator_id=2147483647 WHERE state='pending'",
    "UPDATE posting_documents SET received_revision=2147483647 WHERE state='pending'",
    "INSERT INTO cancelled_operations(operation_id,operator_id,revision) SELECT operation_id,operator_id,received_revision FROM posting_documents WHERE state='pending'",
    "INSERT INTO cancelled_operations(operation_id,operator_id,revision) SELECT operation_id,actor_id,0 FROM posting_events WHERE action='approve'",
    "UPDATE operation_receipts SET result=jsonb_set(result,'{ticket,number}','123456') WHERE result->'ticket'->>'state'='approved'"
  ]
  for(const sql of mutations){
    await admin.query('BEGIN')
    try{
      assert.equal((await admin.query(sql)).rowCount,1)
      await assert.rejects(audit(),/业务单据|处理记录|授权方式/)
    }finally{await admin.query('ROLLBACK')}
  }
  assert.deepEqual(await audit(),expected)
})

test('撤销记账权限和审核并发时按实际生效次序结算，降权后不再准许历史待审单入账',pg,async t=>{
  const {member,writer,sendOrder,api,owner,send,manage,act,policy,audit,book}=await setup(t)
  await act(policy('approval'))
  const a=await sendOrder(deposit('approval',100))
  const b=await sendOrder(deposit('approval',200))
  const [answer]=await Promise.all([
    send('workflow',owner,decision('approve',a.ticket.number)),
    manage('role',{id:member.operator,role:'viewer'})
  ])
  assert.ok(answer.status===409||answer.status===200)
  if(answer.status===409)assert.deepEqual(await answer.json(),{issue:'member'})
  else await answer.arrayBuffer()
  await api('workflow',writer,undefined,401)
  const blocked=await send('workflow',owner,decision('approve',b.ticket.number))
  assert.equal(blocked.status,409)
  assert.deepEqual(await blocked.json(),{issue:'member'})
  await act(decision('reject',b.ticket.number,'权限已变动'))
  const posted=answer.ok?1:0
  assert.equal((await book()).balances[0],2000+posted*100)
  assert.deepEqual(await audit(),{entries:posted,revision:2+posted})
})

test('两个记账人分别送审同一销售单的收款，两位管理者同时通过只入账一张，余款可以收齐',pg,async t=>{
  const lab=await setup(t)
  const {admin,owner,writer,sendOrder,act,policy,book,list,audit}=lab
  const manager=(await lab.account('审核乙')).token
  const other=await lab.account('经办乙','editor')
  await act(policy('approval'))
  await act({...policy('approval'),member:other.operator})
  const names=[card,card,partner]
  const sale=await sendOrder({...deposit('direct',400),t:5,buyer:1,manual:true,total:5000,
    scope:{names,debit:2000}},200,owner)
  const collection=(amount,changes=1)=>({
    operationId:id(),action:'payment',reference:sale.row.id,scope:{names,mode:'approval',changes},
    payment:{amount,time:day+' 15:00',by:'模拟经办',to:'现金'}
  })
  const users=[writer,other.token],managers=[owner,manager]
  const orders=[collection(3100),collection(4200)]
  const pending=await Promise.all(orders.map((request,i)=>sendOrder(request,200,users[i])))
  assert.ok(pending.every(x=>x.ticket.state==='pending' && !x.row && x.revision===3))
  assert.equal((await book()).dueIn,5000)
  assert.equal((await list()).items.length,2)
  for(const [i,token] of users.entries()){
    const mine=await list(token)
    assert.deepEqual(mine.items.map(p=>p.number),[pending[i].ticket.number])
    assert.equal(mine.items[0].afterDue,5000-orders[i].payment.amount)
    await lab.api('operations/'+orders[1-i].operationId,token,undefined,404)
  }
  const approvals=pending.map(x=>decision('approve',x.ticket.number))
  const responses=await Promise.all(approvals.map((cmd,i)=>lab.send('workflow',managers[i],cmd)))
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
  const winner=responses.findIndex(r=>r.ok),otherIndex=1-winner
  const remaining=5000-orders[winner].payment.amount
  assert.deepEqual(await responses[otherIndex].json(),{issue:'remaining',remaining})
  await act(approvals[winner],200,managers[winner])
  const after=await book()
  assert.equal(after.dueIn,remaining)
  assert.equal(after.rows[0].pays.length,1)
  assert.equal(after.revision,4)
  const stale=(await list()).items[0]
  assert.equal(stale.number,pending[otherIndex].ticket.number)
  assert.equal(stale.blocked,'remaining')
  assert.equal(stale.remaining,remaining)
  assert.equal(stale.afterDue,undefined)
  assert.equal((await sendOrder(orders[otherIndex],200,users[otherIndex])).ticket.state,'pending')
  const rejected=decision('reject',pending[otherIndex].ticket.number,'  已收一部分，请核对余款  ')
  await act(rejected)
  await act({...rejected,reason:rejected.reason.trim()})
  const final=await sendOrder(collection(remaining,2),200,users[otherIndex])
  await act(decision('approve',final.ticket.number))
  const latest=await book()
  assert.equal(latest.dueIn,0)
  assert.equal(latest.rows[0].pays.length,2)
  assert.equal(latest.rows[0].pays.reduce((n,p)=>n+p.amount,0),5000)
  assert.equal((await admin.query("SELECT 1 FROM posting_events WHERE action='approve'")).rowCount,2)
  assert.deepEqual(await audit(),{revision:5,entries:1})
})

test('预估扣料、采购多付和未定价付款，只在可通过的待审单提示金额和结存',pg,async t=>{
  const {owner,writer,sendOrder,act,policy,book,list,audit}=await setup(t)
  await act(policy('approval'))
  const request={...deposit('approval',2200),t:3,scope:{names:[card,card],mode:'approval',debit:2000}}
  const ticket=(await sendOrder(request)).ticket.number
  const first=(await list(writer)).items[0]
  assert.equal(first.afterDebit,-200)
  assert.equal(first.afterDue,undefined)
  assert.equal((await book()).balances[0],2000)
  await sendOrder(deposit(),200,owner)
  const frozen=(await list()).items[0]
  assert.equal(frozen.blocked,'weight')
  assert.equal(frozen.afterDebit,undefined)
  await act(decision('approve',ticket),409)
  await act(decision('withdraw',ticket),200,writer)
  const names=[partner,card]
  for(const total of [1000,null]){
    const {row}=await sendOrder({...deposit(),t:0,a:1,manual:true,total,scope:{names}},200,owner)
    const cmd={operationId:id(),action:'payment',reference:row.id,scope:{names,mode:'approval',changes:1},
      payment:{amount:1020,time:day+' 11:00',by:'模拟经办',method:'现金'}}
    const n=(await sendOrder(cmd)).ticket.number
    const details=(await list()).items[0]
    assert.equal(details.afterDue,total===null?undefined:-20)
    assert.equal(details.blocked,undefined)
    assert.equal(details.afterDebit,undefined)
    await act(decision('approve',n))
    const posted=(await list(writer,true)).items[0]
    assert.equal(posted.state,'approved')
    assert.equal(posted.afterDue,undefined)
    assert.equal(posted.blocked,undefined)
    const next=(await sendOrder({...cmd,operationId:id(),scope:{...cmd.scope,changes:2}})).ticket.number
    await sendOrder({...cmd,operationId:id(),scope:{names,changes:2}},200,owner)
    assert.equal((await list()).items[0].blocked,'changed')
    await sendOrder({operationId:id(),action:'void',reference:row.id,reason:'模拟作废',scope:{names,changes:3}},200,owner)
    const closed=(await list()).items[0]
    assert.equal(closed.blocked,'voided')
    assert.equal(closed.voided,true)
    await act(decision('approve',next),409)
    await act(decision('reject',next,'原单已作废'))
  }
  assert.deepEqual(await audit(),{revision:11,entries:3})
})

test('回执正文过期后，仍按入账时的位置核对提交的重量、单价、收付人与渠道',pg,async t=>{
  const {owner,admin,sendOrder,act,policy,audit,book}=await setup(t)
  await act(policy('approval'))
  const names=[partner,card]
  const stock=await sendOrder({...deposit(),t:0,a:1,w:125000,price:12.3456,material:'板料',
    direct:true,scope:{names}},200,owner)
  assert.equal(stock.row.total,154320)
  const reference=stock.row.id
  async function approve(changes,payment){
    const queued=await sendOrder({operationId:id(),action:'payment',reference,
      scope:{names,mode:'approval',changes},payment})
    await act(decision('approve',queued.ticket.number))
  }
  await approve(1,{amount:1203,time:day+' 11:00',by:'示例甲',method:'现金'})
  await sendOrder({operationId:id(),action:'attach',reference,scope:{names,changes:2},
    payment:0,files:[proof]},200,owner)
  await approve(3,{amount:1204,time:day+' 11:10',by:'示例乙',from:'模拟转出端',to:'模拟转入端'})
  await sendOrder({operationId:id(),action:'void',reference,scope:{names,changes:4},reason:'模拟撤销'},200,owner)
  const {directory,opening,revision}=await book(owner)
  directory.names[1]='模拟更名'
  await sendOrder({operationId:id(),action:'directory',revision,directory,opening},200,owner)
  const sale=await sendOrder({...deposit(),t:5,buyer:1,w:1,price:321.3456,manual:true,total:508,
    scope:{names:[card,card,directory.names[1]],debit:2000}},200,owner)
  await sendOrder({operationId:id(),action:'payment',reference:sale.row.id,
    scope:{names:[card,card,directory.names[1]],changes:1},
    payment:{by:'示例丙',amount:508,time:day+' 12:00',to:'微信'}},200,owner)
  const expected=await audit()
  await admin.query("UPDATE operation_receipts SET result=NULL,expires=now()-interval '1 day'")
  assert.deepEqual(await audit(),expected)
  const faults=[
    [reference,'{price}',12.3457],[reference,'{material}','旧料'],[reference,'{pays,0,by}','示例丁'],
    [reference,'{pays,0,to}','模拟更名'],[reference,'{pays,1,from}','模拟改名端'],
    [reference,'{pays,1,to}','模拟替代端'],[sale.row.id,'{pays,0,to}','其他'],
    [sale.row.id,'{pays,0,from}',partner]
  ]
  for(const [ref,path,value] of faults){
    await admin.query('BEGIN')
    try{
      const result=await admin.query('UPDATE entries SET document=jsonb_set(document,$2::text[],$3::jsonb) WHERE reference=$1',
        [ref,path,JSON.stringify(value)])
      assert.equal(result.rowCount,1)
      await assert.rejects(audit,/提交与入账明细不一致/)
    }finally{await admin.query('ROLLBACK')}
  }
  assert.deepEqual(await audit(),expected)
})
