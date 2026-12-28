// Only a freshly created cluster fixture is used. The pressure source has no
// service address or credential option and never prints requests or responses.
const assert=require('node:assert/strict')
const {setTimeout:delay}=require('node:timers/promises')
const {load,round,phase}=require('./volume.cjs')
const {samples,collect}=require('./load.cjs')
const {id,day}=require('./tenant.cjs')

async function complete(jobs){
  const results=await Promise.allSettled(jobs)
  const failed=results.find(r=>r.status==='rejected')
  if(failed)throw failed.reason
  return results.map(r=>r.value)
}

async function exercise(sample,minutes){
  const {actors,summary}=sample,metrics=samples()
  const state={revision:summary.revision,entries:summary.entries,balances:[...summary.balances]}
  let due=summary.dueOut,ticks=0,maxGapMs=0,peakMiB=0,prior=0,elapsed=0
  const modes=['direct','review','approval']
  const groups=modes.map(()=>[])
  for(let member=1;member<actors.length;member++)groups[(member-1)%3].push(member)
  async function call(member,route,tag,body){
    const start=performance.now()
    let result
    try{result=await sample.request(member,route,body,{client:'192.0.2.81'})}
    finally{metrics.add(tag,performance.now()-start,result?.status??0)}
    assert.equal(result.status,200)
    return JSON.parse(result.bytes)
  }
  function compare(book){
    for(const key of ['revision','entries','balances'])assert.deepEqual(book[key],state[key])
    assert.equal(book.dueOut,due)
    for(const key of ['unpriced','dueIn','overpaid'])assert.equal(book[key],summary[key])
  }
  function post(receipt,command){
    assert.equal(receipt.operationId,command.operationId)
    assert.deepEqual(receipt.before,state)
    assert.equal(receipt.revision,++state.revision)
    const {row}=receipt
    if(command.action==='create'){
      assert.equal(row.i,state.entries++)
      assert.equal(row.w,command.w)
      assert.equal(row.total,command.total)
      assert.equal(row.pays.length,0)
      state.balances[0]+=command.w
      due+=command.total
    }else{
      assert.equal(row.id,command.reference)
      assert.equal(row.pays.length,1)
      assert.equal(row.pays[0].amount,command.payment.amount)
      due-=command.payment.amount
    }
    assert.deepEqual(receipt.balances,state.balances)
  }
  async function tick(writers,orders){
    const start=performance.now()
    if(prior)maxGapMs=Math.max(maxGapMs,Date.now()-prior)
    prior=Date.now()
    const replies=await complete(actors.map(async(_,index)=>{
      const slot=writers.indexOf(index)
      if(slot!==-1)return call(index,'ledger',modes[slot]+'-'+orders[slot].action,orders[slot])
      const full=(index+ticks)%6===0
      const book=full?await call(index,'ledger/summary','readSummary'):await call(index,'revision','revision')
      assert.ok(book.revision>=state.revision&&book.revision<=state.revision+2)
      if(full)assert.equal(book.rows.length,50)
    }))
    const [direct,review,approval]=writers.map(n=>replies[n])
    assert.ok(Number.isSafeInteger(direct.documentNumber))
    assert.equal(review.ticket.state,'reviewing')
    assert.equal(approval.ticket.state,'pending')
    assert.equal(approval.operationId,orders[2].operationId)
    assert.deepEqual(approval.balances,[])
    assert.equal(approval.row,undefined)
    for(const i of [0,1].sort((a,b)=>replies[writers[a]].revision-replies[writers[b]].revision))
      post(replies[writers[i]],orders[i])

    const [list,mine,before]=await complete([
      call(0,'workflow/open/0','inbox'),call(writers[2],'workflow/open/0','mine'),
      call(0,'ledger/summary','beforeApproval')
    ])
    compare(before)
    assert.equal(before.workOpen,true)
    assert.equal(list.items.length,2)
    assert.equal(mine.items.length,1)
    assert.equal(mine.items[0].number,approval.ticket.number)
    assert.equal(mine.members.length,0)
    const pending=list.items.find(i=>i.number===approval.ticket.number)
    assert.equal(pending.state,'pending')
    assert.equal(pending.blocked,undefined)
    if(orders[2].action==='payment'){
      assert.equal(pending.reference,orders[2].reference)
      assert.equal(pending.amount,orders[2].payment.amount)
      assert.equal(pending.afterDue,pending.total-pending.amount)
      assert.equal(mine.items[0].afterDue,pending.afterDue)
    }else assert.equal(pending.w,orders[2].w)
    assert.ok(list.items.some(i=>i.number===review.ticket.number&&i.state==='reviewing'))
    const actions=[{action:'approve',number:approval.ticket.number,operationId:id()},
      {action:'review',number:review.ticket.number,operationId:id()}]
    const decide=async repeat=>complete(actions.map(async c=>{
      const result=await call(0,'workflow',repeat?'repeatDecision':c.action,c)
      assert.deepEqual(result,{ok:true})
    }))
    await decide(false)
    const [accepted,replay,after]=await complete([
      call(writers[2],'operations/'+approval.operationId,'receipt'),
      call(writers[2],'ledger','repeatSubmission',orders[2]),
      call(0,'ledger/summary','afterApproval'),decide(true)
    ])
    assert.equal(accepted.ticket.state,'approved')
    assert.equal(accepted.ticket.number,approval.ticket.number)
    assert.deepEqual(replay,accepted)
    post(accepted,orders[2])
    compare(after)
    assert.equal(after.workOpen,false)
    ticks++
    if(ticks%60===0){
      const point=await collect(sample)
      phase('workflowMinute',{ticks,...point})
      assert.equal(point.poolErrors,0)
      peakMiB=Math.max(peakMiB,point.rssMiB)
    }
    await delay(Math.max(0,1000-(performance.now()-start)))
    return [direct,review,accepted]
  }
  try{
    await complete(groups.flatMap((members,slot)=>slot===0?[]:members.map(i=>call(0,'workflow','policy',{
      operationId:id(),action:'policy',member:actors[i].operator,previous:'direct',mode:modes[slot]
    }))))
    const begin=performance.now()
    // Finish both halves of a pair, even if the duration ends just after a purchase.
    do{
      const cycle=ticks/2
      const writers=groups.map(g=>g[cycle%g.length])
      const source=cycle%11+1
      const purchases=modes.map((mode,k)=>({action:'create',operationId:id(),d:day,t:0,a:source,b:0,
        manual:true,w:1000+cycle%10+k,total:135000+k,scope:{mode,names:['供应'+source,'库存']}}))
      const posted=await tick(writers,purchases)
      assert.equal(new Set(posted.map(r=>r.row.id)).size,3)
      const payments=purchases.map((p,k)=>({action:'payment',operationId:id(),reference:posted[k].row.id,
        payment:{amount:p.total-(cycle%2)*100,time:day+' 10:25',method:'现金',by:'模拟经办'},
        scope:{...p.scope,changes:1}}))
      await tick(writers,payments)
      elapsed=performance.now()-begin
    }while(elapsed<minutes*60000)
    assert.equal((await call(0,'workflow/open/0','inbox')).items.length,0)
    compare(await call(0,'ledger/summary','final'))
    const audit=await sample.audit()
    assert.equal(audit.entries,state.entries)
    assert.equal(audit.revision,state.revision)
    assert.equal(state.entries-summary.entries,ticks/2*3)
    assert.equal(state.revision-summary.revision,ticks*3)
    const final=await collect(sample)
    assert.equal(final.poolErrors,0)
    phase('workflowVerified',{ticks,maxGapMs,elapsed:round(elapsed),revision:state.revision,entries:state.entries,
      approvals:ticks,reviews:ticks,added:state.entries-summary.entries,posted:state.revision-summary.revision,
      dueChange:due-summary.dueOut,peakMiB:Math.max(peakMiB,final.rssMiB),...final})
  }finally{metrics.emit('workflow',{ticks})}
}

async function main(){
  const users=Number(process.env.GOLD_LOAD_USERS||20),minutes=Number(process.env.GOLD_LOAD_MINUTES||30)
  const entries=Number(process.env.GOLD_LOAD_ROWS||100000)
  assert.ok(Number.isInteger(entries)&&entries>=10000&&entries<=1000000)
  assert.ok(Number.isInteger(users)&&users>=4&&users<=50)
  assert.ok(Number.isInteger(minutes)&&minutes>=1&&minutes<=180)
  phase('parameters',{users,minutes,entries})
  const cleanup=[]
  try{
    const sample=await load({after:fn=>cleanup.push(fn)},entries,users)
    try{await exercise(sample,minutes)}
    catch(error){
      phase('failedRun',{audit:'diagnostic'})
      try{await sample.audit()}catch{phase('failedRun',{audit:'unavailable'})}
      throw error
    }finally{await sample.stop()}
  }finally{for(const fn of cleanup)await fn()}
}

main().catch(error=>{
  const line=error.stack?.match(/(?:workflow-soak|volume|production|cluster|http-fixture)\.cjs:\d+/)?.[0]||'unknown'
  console.error('混合记账和审核演练未通过',line)
  process.exitCode=1
})
