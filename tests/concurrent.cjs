// Run against the production entry point and a newly created disposable database.
// The client identities are separate. They share one simulated site address.
const assert=require('node:assert/strict')
const {test}=require('node:test')
const {load,round,phase}=require('./volume.cjs')
const {stats}=require('./load.cjs')
const {id,day}=require('./tenant.cjs')

test('生产入口独立建单、逐单付款、同号重放、逐人配置、混合审批和整库核验',async t=>{
  const rows=Number(process.env.GOLD_LOAD_ROWS||100000)
  const count=Number(process.env.GOLD_LOAD_USERS||50)
  const cards=Number(process.env.GOLD_LOAD_CARDS||12)
  assert.ok(Number.isInteger(cards)&&cards>=12&&cards<=512)
  assert.ok(Number.isInteger(rows)&&rows>=10000&&rows<=1000000)
  assert.ok([3,10,20,50].includes(count))
  const sample=await load(t,rows,count)
  const {request,summary,actors}=sample
  const caller={client:'192.0.2.81'}
  const owner=0
  let revision=summary.revision,entries=rows,due=summary.dueOut
  const balances=[...summary.balances]
  const readers=Array.from({length:count},(_,index)=>index)

  async function checked(index,path,command,headers){
    const response=await request(index,path,command,{...caller,headers})
    assert.equal(response.status,200,'请求未成功，状态 '+response.status)
    return JSON.parse(response.bytes)
  }
  async function batch(route,source,commands,label,repeat=false){
    const start=performance.now(),arrivals=[],codes={}
    const settled=await Promise.allSettled(source.map(async(index,i)=>{
      const result=await request(index,route,commands[i],{...caller,
        headers:route==='ledger'?{'GoldLedger-Return':'summary'}:{}})
      arrivals.push(performance.now()-start)
      codes[result.status]=(codes[result.status]||0)+1
      assert.equal(result.status,200)
      const data=JSON.parse(result.bytes)
      if(route==='ledger'){
        assert.equal(data.operationId,commands[i].operationId)
        if(repeat||data.ticket?.state==='pending')assert.equal(data.summary,undefined)
        else{
          assert.equal(data.summary.revision,data.revision)
          assert.equal(data.summary.username,actors[index].username)
          assert.deepEqual(data.summary.balances,data.balances)
        }
        delete data.summary
      }else assert.deepEqual(data,{ok:true})
      return data
    }))
    const failed=settled.filter(a=>a.status==='rejected').length
    phase('independent',{label,requests:source.length,failed,codes,
      ...(arrivals.length?stats(arrivals):{}),elapsed:round(performance.now()-start)})
    assert.equal(failed,0)
    return settled.map(x=>x.value)
  }
  function update(receipts,cmds){
    const operations=new Map(cmds.map(c=>[c.operationId,c]))
    for(const result of [...receipts].sort((a,b)=>a.revision-b.revision)){
      const input=operations.get(result.operationId)
      assert.ok(input)
      operations.delete(input.operationId)
      assert.deepEqual(result.before,{revision,entries,balances})
      assert.equal(result.revision,++revision)
      if(input.action==='create'){
        assert.equal(result.row.i,entries++)
        assert.equal(result.row.w,input.w)
        balances[input.b]+=input.w
        if(input.t===0){
          assert.equal(result.row.total,input.total)
          due+=input.total
        }
      }else{
        assert.equal(result.row.id,input.reference)
        assert.equal(result.row.pays.length,input.scope.changes)
        assert.equal(result.row.pays.at(-1).amount,input.payment.amount)
        due-=input.payment.amount
      }
      assert.deepEqual(result.balances,balances)
    }
    assert.equal(operations.size,0)
  }
  async function compare(){
    const latest=await checked(owner,'ledger/summary')
    assert.equal(latest.revision,revision)
    assert.equal(latest.entries,entries)
    assert.deepEqual(latest.balances,balances)
    assert.equal(latest.dueOut,due)
    for(const key of ['dueIn','overpaid','unpriced'])assert.equal(latest[key],summary[key])
  }
  try{
    // Grow the reviewed directory only through normal authorized writes.
    // Keep the additional setup outside the measured business bursts.
    const extra=cards-summary.balances.length
    const directory=structuredClone(summary.directory)
    const opening=[...summary.opening]
    delete directory.log
    delete directory.legacyBuyers
    for(let i=0;i<extra;i++){
      directory.names.push('合成存料卡'+(i+1))
      directory.links.push([])
      directory.profiles.push({type:'公司',stock:true})
      opening.push(0)
      const body={operationId:id(),action:'directory',revision,directory,opening}
      const result=await checked(owner,'ledger',body)
      assert.equal(result.revision,++revision)
      balances.push(0)
      assert.deepEqual(result.balances,balances)
    }
    const initial=revision
    const metrics=async stage=>{
      const [{bytes}]=(await sample.target.manager.query(
        "SELECT pg_table_size('company_book'::regclass)::text AS bytes")).rows
      const page=await checked(owner,'ledger/summary')
      const {directory:snapshot}=page
      assert.equal(snapshot.names.length,cards)
      assert.deepEqual(snapshot.names,directory.names)
      assert.deepEqual(page.opening,opening)
      assert.equal(page.revision,revision)
      phase('catalog',{stage,cards,extra,bytes:Number(bytes),catalogBytes:Buffer.byteLength(JSON.stringify(snapshot))})
      return snapshot
    }
    const prepared=await metrics('prepared')
    const headers={'GoldLedger-Revision':String(revision),'GoldLedger-Work':'direct.0'}
    const sessions=await Promise.all(readers.map(index=>checked(index,'revision',undefined,headers)))
    for(const result of sessions)assert.deepEqual(result,{revision})
    let lastPayments
    for(const size of [3,10,20,50].filter(n=>n<=count)){
      const group=readers.slice(0,size)
      const orders=group.map(i=>({
        operationId:id(),action:'create',t:0,a:1+i%11,b:0,d:day,w:1030+i,manual:true,total:140000+i,
        scope:{names:['供应'+(1+i%11),'库存'],mode:'direct'}
      }))
      const results=await batch('ledger',group,orders,'purchase')
      update(results,orders)
      assert.equal(new Set(results.map(r=>r.documentNumber)).size,size)
      assert.deepEqual(await batch('ledger',group,orders,'purchaseReplay',true),results)
      const payments=group.map(i=>({operationId:id(),action:'payment',reference:results[i].row.id,
        scope:{...orders[i].scope,changes:1},payment:{amount:2320+i,time:day+' 10:25',method:'现金',by:'模拟经办'}}))
      const paid=await batch('ledger',group,payments,'payment')
      update(paid,payments)
      lastPayments=payments
      assert.deepEqual(await batch('ledger',group,payments,'paymentReplay',true),paid)
      await compare()
    }
    const modes=['direct','approval','review']
    const policies=readers.filter(i=>i%3!==0).map(i=>({
      operationId:id(),action:'policy',member:actors[i].operator,previous:'direct',mode:modes[i%3]
    }))
    const bosses=policies.map(()=>owner)
    await batch('workflow',bosses,policies,'policy')
    const head=await checked(1,'revision',undefined,{...headers,'GoldLedger-Revision':String(revision)})
    assert.equal(head.postingMode,'approval')
    assert.equal(head.revision,revision)
    const orders=readers.map(i=>({operationId:id(),action:'create',t:2,a:0,b:0,d:day,w:65+i,
      scope:{names:['库存','库存'],mode:modes[i%3]}}))
    const mixed=await batch('ledger',readers,orders,'mixed')
    assert.deepEqual(await batch('ledger',readers,orders,'mixedReplay',true),mixed)
    for(const [i,r] of mixed.entries()){
      if(i%3===1){
        assert.equal(r.ticket.state,'pending')
        assert.equal(r.row,undefined)
        assert.equal(r.before,undefined)
        assert.deepEqual(r.balances,[])
      }else if(i%3===2)assert.equal(r.ticket.state,'reviewing')
      else assert.ok(Number.isInteger(r.documentNumber))
    }
    const effective=(_,i)=>i%3!==1
    update(mixed.filter(effective),orders.filter(effective))
    await compare()
    const pending=await checked(owner,'workflow')
    assert.equal(pending.items.length,policies.length)
    const actions=pending.items.map(item=>({operationId:id(),action:item.state==='pending'?'approve':'review',number:item.number}))
    await batch('workflow',bosses,actions,'decision')
    await batch('workflow',bosses,actions,'decisionReplay',true)
    const waiting=readers.filter(i=>i%3===1)
    const documents=waiting.map(i=>orders[i])
    const approved=await batch('ledger',waiting,documents,'approvedLookup',true)
    for(const item of approved)assert.equal(item.ticket.state,'approved')
    update(approved,documents)
    assert.equal((await checked(owner,'workflow')).items.length,0)
    await compare()
    // Large queues must not drop older requests when the first page is
    // settled. Half the original purchases will still have a small balance.
    phase('mixedComplete',{entries,revision,people:count,posted:revision-initial,added:entries-rows})
    const commands=readers.filter(i=>i>0&&i%3!==1).map(i=>({
      operationId:id(),action:'policy',member:actors[i].operator,previous:modes[i%3],mode:'approval'
    }))
    await batch('workflow',commands.map(()=>owner),commands,'enableApproval')
    const amounts=lastPayments.map((p,i)=>({...p,operationId:id(),scope:{...p.scope,changes:2,mode:i?'approval':'direct'},
      payment:{...p.payment,amount:137680-i%2*100,time:day+' 11:30'}}))
    const queued=await batch('ledger',readers,amounts,'finalPayment')
    assert.deepEqual(await batch('ledger',readers,amounts,'finalPaymentReplay',true),queued)
    update(queued.slice(0,1),amounts.slice(0,1))
    await compare()
    const expected=new Map(queued.slice(1).map((result,i)=>{
      assert.equal(result.ticket.state,'pending')
      return [result.ticket.number,amounts[i+1]]
    }))
    assert.equal(expected.size,count-1)
    const pages=[]
    let cursor=0
    do{
      const list=await checked(owner,'workflow/open/'+cursor)
      assert.equal(list.items.length,Math.min(expected.size,40))
      pages.push(list.items.length)
      const decisions=list.items.map(item=>{
        const input=expected.get(item.number)
        assert.equal(item.state,'pending')
        assert.equal(item.reference,input.reference)
        assert.equal(item.amount,input.payment.amount)
        assert.equal(item.afterDue,137680-item.amount)
        assert.equal(item.blocked,undefined)
        assert.equal(item.afterDebit,undefined)
        assert.ok(expected.delete(item.number))
        return {operationId:id(),action:'approve',number:item.number}
      })
      const manager=decisions.map(()=>owner)
      await batch('workflow',manager,decisions,'confirmPayment')
      await batch('workflow',manager,decisions,'confirmPaymentReplay',true)
      cursor=list.next
      assert.equal(cursor!=null,expected.size>0)
    }while(cursor)
    assert.equal(expected.size,0)
    const final=await batch('ledger',readers.slice(1),amounts.slice(1),'finalPaymentLookup',true)
    for(const [i,item] of final.entries()){
      assert.equal(item.ticket.state,'approved')
      assert.equal(item.ticket.number,queued[i+1].ticket.number)
    }
    update(final,amounts.slice(1))
    assert.equal((await checked(owner,'workflow')).items.length,0)
    await compare()
    phase('paymentsComplete',{pages,changes:count})
    assert.deepEqual(await metrics('posted'),prepared)
    const audit=await sample.audit()
    assert.equal(audit.revision,revision)
    assert.equal(audit.entries,entries)
    const expectedOrders=[3,10,20,50].filter(n=>n<=count).reduce((sum,n)=>sum+n,count)
    assert.equal(entries-rows,expectedOrders)
    assert.equal(revision-initial,expectedOrders*2)
    phase('verified',{entries,revision,people:count,prepared:extra,posted:revision-initial,added:entries-rows})
  }finally{await sample.stop()}
})
