// Reproducible application-level latency and interrupted HTTP requests.
// No OS network changes. The production app and Prisma run unmodified.
const assert=require('node:assert/strict')
const {setTimeout:delay}=require('node:timers/promises')
const {remoteService}=require('../src/remote.mjs')
const {day}=require('./tenant.cjs')
const {simulated}=require('./traffic.cjs')
const {phase,round}=require('./volume.cjs')
const {stats}=require('./load.cjs')

async function exercise(sample,edge,delayProfile){
  let droppedRequest=0,droppedResponse=0,lostCheck=0,tried=0,forwarded=0
  let problem='',held,receiptUnavailable=false
  const sent=new Map()
  async function transport(url,options){
    if(url.endsWith('/ledger')){
      tried++
      const key=JSON.parse(options.body).operationId
      assert.match(key,/^[0-9a-f]{32}$/)
      if(sent.has(key))assert.ok(sent.get(key)===options.body,'同一标识的请求内容不可改变')
      sent.set(key,options.body)
      if(problem==='before'){
        problem=''
        held={url,options}
        droppedRequest++
        await delay(90)
        throw TypeError('合成断线')
      }
      forwarded++
      const reply=await fetch(url,options)
      if(problem==='after'){
        problem=''
        droppedResponse++
        assert.equal(reply.status,200)
        await reply.arrayBuffer()
        throw TypeError('合成回复丢失')
      }
      return reply
    }
    if(receiptUnavailable&&url.includes('/operations/')){
      lostCheck++
      throw TypeError('暂时未接入网络')
    }
    return fetch(url,options)
  }
  const a=remoteService(edge.origin,transport,{requireReceipts:true}).session(sample.actors[0].token)
  const b=remoteService(edge.origin,fetch,{requireReceipts:true}).session(sample.actors[1].token)
  const entry=weight=>({action:'create',t:2,a:0,b:0,w:weight,d:day})
  let committed=0,net=sample.summary.balances[0],state=await a.summary()
  const expect=async(result,weight)=>{
    if(result){
      net+=weight
      assert.equal(result.revision,state.revision+1)
      assert.equal(result.row.i,state.entries)
      assert.equal(result.row.w,weight)
      assert.equal(result.balances[0],net)
      committed++
    }
    const before=performance.now()
    state=await a.summary()
    const elapsed=performance.now()-before
    assert.equal(state.entries,sample.summary.entries+committed)
    assert.equal(state.revision,sample.summary.revision+committed)
    assert.equal(state.balances[0],net)
    return elapsed
  }
  const start=performance.now()
  // All timing samples use actual server responses. Recovery cases below are
  // reported separately so an injected missing reply is never counted as fast.
  for(const rtt of [0,200,500]){
    delayProfile.rtt=rtt
    const saved=[],summary=[],full=[]
    for(let index=0;index<20;index++){
      const before=performance.now()
      const result=await a.submit(state.revision,entry(index+1))
      saved.push(performance.now()-before)
      summary.push(await expect(result,index+1))
      full.push(performance.now()-before)
    }
    phase('network',{rtt,jitter:rtt/5,n:saved.length,confirmed:stats(saved),summary:stats(summary),both:stats(full)})
  }
  delayProfile.rtt=200
  for(let i=0;i<4;i++){
    problem='after'
    const result=await a.submit(state.revision,entry(500))
    assert.equal(a.pending,null)
    await expect(result,500)
  }
  for(let i=0;i<4;i++){
    problem='before'
    await assert.rejects(a.submit(state.revision,entry(611)),{unconfirmed:true})
    assert.ok(a.pending.missing)
    const calls=tried
    await assert.rejects(a.submit(state.revision,entry(612)),{unconfirmed:true})
    assert.equal(tried,calls)
    if(i%2===0){
      const result=await a.retryPending()
      assert.equal(tried,calls+1)
      await expect(result,611)
    }else{
      assert.equal(await a.stopPending(),null)
      assert.equal(tried,calls)
      const late=await fetch(held.url,held.options)
      assert.equal(late.status,409)
      await expect(null,0)
    }
    assert.equal(a.pending,null)
  }
  // A commits; both the first response and its initial check are lost.
  // B then commits an independent operation. A must recover only A's result.
  problem='after'
  receiptUnavailable=true
  await assert.rejects(a.submit(state.revision,entry(800)),{unconfirmed:true})
  const first=state
  assert.ok(a.pending)
  const current=await b.summary()
  assert.equal(current.revision,first.revision+1)
  const second=await b.submit(current.revision,entry(900))
  assert.equal(second.revision,first.revision+2)
  committed+=2
  net+=1700
  await expect(null,0)
  assert.ok(a.pending)
  const count=tried
  receiptUnavailable=false
  const found=await a.pendingResult()
  assert.equal(found.row.w,800)
  assert.equal(found.revision,first.revision+1)
  assert.ok(a.acknowledge(found))
  assert.equal(tried,count)
  assert.equal(a.pending,null)
  const confirmed=await b.summary()
  assert.equal(confirmed.revision,state.revision)
  assert.deepEqual(confirmed.balances,state.balances)
  assert.equal(droppedRequest,4)
  assert.equal(droppedResponse,5)
  assert.equal(lostCheck,1)
  assert.equal(forwarded+1,committed)
  assert.equal(sent.size,committed-1+2)
  phase('interruptions',{droppedRequest,droppedResponse,lostCheck,explicitRetries:2,
    cancelled:2,refusedLate:2,normalWrites:60,confirmed:committed,ms:round(performance.now()-start)})
  await workflowNetwork(sample,edge,delayProfile)
  await a.logout()
  await assert.rejects(a.head(),{status:401})
  await b.logout()
}

// Exercise the scoped workflow over the same service and delayed transport.
// Two of the participants also poll in the background as on shared devices.
async function workflowNetwork(sample,edge,profile){
  let lost=0,checks=0,posts=0,decisions=0,repeat=0
  const client=index=>{
    let drop='',missing=false,replay
    async function transport(url,options){
      if(missing&&url.includes('/operations/')){
        missing=false
        checks++
        throw TypeError('合成核对中断')
      }
      const write=options.method==='POST'&&url.endsWith('/ledger')
      const decide=options.method==='POST'&&url.endsWith('/workflow')
      if(write){
        const command=JSON.parse(options.body)
        assert.ok(command.scope&&!('revision' in command))
        posts++
      }
      if(decide)decisions++
      const reply=await fetch(url,options)
      if((write&&drop==='ledger')||(decide&&drop==='workflow')){
        drop=''
        assert.equal(reply.status,200)
        await reply.arrayBuffer()
        if(decide)replay=[url,options]
        lost++
        throw TypeError('合成响应丢失')
      }
      return reply
    }
    return {
      api:remoteService(edge.origin,transport,{requireReceipts:true}).session(sample.actors[index].token),
      lose(path,firstCheck=false){drop=path;missing=firstCheck},
      async replay(){
        assert.ok(replay)
        const reply=await fetch(...replay)
        assert.equal(reply.status,200)
        assert.deepEqual(await reply.json(),{ok:true})
        repeat++
        replay=null
      }
    }
  }
  const owner=client(0),submitter=client(1),reviewer=client(2),other=client(3)
  const shop=owner.api,agent=submitter.api,clerk=reviewer.api,peer=other.api
  const first=await shop.summary()
  for(const [i,mode] of [[1,'approval'],[2,'review'],[3,'approval']]){
    const response=await shop.decide({action:'policy',member:sample.actors[i].operator,previous:'direct',mode})
    assert.equal(response.ok,true)
  }
  const names=['库存','库存','供应1']
  const deposit=(w,mode)=>({action:'create',t:2,a:0,b:0,w,d:day,scope:{names:names.slice(0,2),mode}})
  let completed=0,delta=0
  for(const rtt of [200,500]){
    profile.rtt=rtt
    const start=performance.now()
    const before=await shop.summary()
    assert.equal(before.workOpen,false)
    const saved=await shop.submit(before.revision,{action:'create',t:5,a:0,b:0,buyer:1,w:300,d:day,
      manual:true,total:5000,scope:{mode:'direct',names,debit:before.balances[0]}})
    const reference=saved.row.id
    const collect=(amount,changes=1)=>({action:'payment',reference,scope:{mode:'approval',names,changes},
      payment:{amount,by:'模拟经办',to:'现金',time:day+' 11:08'}})
    const [own,remote,third]=await Promise.all([agent.summary(),peer.summary(),clerk.summary()])
    assert.equal(own.revision,saved.revision)
    assert.equal(own.postingMode,'approval')
    // Only the pending statement is stored. Lose both answers, then let a
    // different user submit an overlapping collection on that same sale.
    submitter.lose('ledger',true)
    await assert.rejects(agent.submit(own.revision,collect(3100)),{unconfirmed:true})
    assert.ok(agent.pending)
    const count=posts
    await assert.rejects(agent.submit(own.revision,collect(3101)),{unconfirmed:true})
    assert.equal(posts,count)
    const rival=await peer.submit(remote.revision,collect(4200))
    assert.equal(rival.ticket.state,'pending')
    const untouched=await shop.summary()
    assert.equal(untouched.dueIn,before.dueIn+5000)
    assert.equal(untouched.revision,saved.revision)
    assert.equal(untouched.workOpen,true)
    const mine=(await agent.work()).items
    assert.equal(mine.length,1)
    assert.equal(mine[0].afterDue,1900)
    assert.notEqual(mine[0].number,rival.ticket.number)
    const decision={action:'approve',number:mine[0].number}
    // A real posted write and an approval may complete in either order.
    owner.lose('workflow')
    reviewer.lose('ledger')
    const [review]=await Promise.all([
      clerk.submit(third.revision,deposit(125,'review')),
      assert.rejects(shop.decide(decision),/合成响应丢失/)
    ])
    assert.equal(review.ticket.state,'reviewing')
    assert.equal(clerk.pending,null)
    const prior=posts
    const approved=await agent.retryPending()
    assert.equal(approved.ticket.state,'approved')
    assert.equal(approved.ticket.number,decision.number)
    assert.equal(approved.row.id,reference)
    assert.deepEqual(approved.row.pays.map(p=>p.amount),[3100])
    assert.equal(posts,prior)
    assert.equal(agent.pending,null)
    const history=(await shop.work(true)).items
    assert.equal(history.find(t=>t.number===decision.number)?.state,'approved')
    await owner.replay()
    await assert.rejects(shop.decide(decision),{status:409,issue:'decided'})
    const blocked=(await peer.work()).items[0]
    assert.equal(blocked.blocked,'remaining')
    assert.equal(blocked.remaining,1900)
    await assert.rejects(shop.decide({action:'approve',number:rival.ticket.number}),
      {status:409,issue:'remaining',remaining:1900})
    await shop.decide({action:'reject',number:rival.ticket.number,reason:'已收一部分，请核对余款'})
    await shop.decide({action:'review',number:review.ticket.number})
    assert.equal((await peer.work(true)).items.find(t=>t.number===blocked.number)?.state,'rejected')
    const latest=await peer.summary()
    other.lose('ledger')
    const final=await peer.submit(latest.revision,collect(1900,2))
    assert.equal(final.ticket.state,'pending')
    const due=(await shop.work()).items
    assert.equal(due.length,1)
    assert.equal(due[0].afterDue,0)
    await shop.decide({action:'approve',number:final.ticket.number})
    const book=await shop.summary()
    assert.equal(book.workOpen,false)
    assert.equal(book.entries,before.entries+2)
    assert.equal(book.revision,before.revision+4)
    for(const key of ['dueIn','dueOut','unpriced','overpaid'])assert.equal(book[key],before[key])
    delta+=125-300
    completed++
    const confirmed=await shop.entry(book.revision,saved.row.i)
    assert.deepEqual(confirmed.pays.map(p=>p.amount),[3100,1900])
    assert.deepEqual(book.balances,first.balances.map((n,i)=>i?n:n+delta))
    phase('workflowNetwork',{rtt,jitter:rtt/5,ms:round(performance.now()-start),
      payments:confirmed.pays.length,received:confirmed.pays.reduce((n,p)=>n+p.amount,0),open:book.workOpen})
  }
  assert.equal(completed,2)
  assert.equal(posts,10)
  assert.equal(lost,8)
  assert.equal(checks,2)
  assert.equal(repeat,2)
  assert.equal(decisions,15)
  const current=await Promise.all([shop.summary(),agent.summary(),clerk.summary(),peer.summary()])
  for(const [i,book] of current.entries()){
    assert.equal(book.entries,first.entries+4)
    assert.equal(book.revision,first.revision+8)
    // The owner has finished all decisions. The three editors retain
    // access to their own history even with no outstanding requests.
    assert.equal(book.workOpen,i!==0)
    assert.deepEqual(book.balances,current[0].balances)
    assert.equal(book.dueIn,first.dueIn)
  }
  for(const api of [shop,agent,clerk,peer])assert.equal((await api.work()).items.length,0)
  phase('workflowInterruptions',{lost,checks,posts,decisions,repeat,blockedOverpayments:2,confirmedCollections:4})
}

async function main(){
  const profile={rtt:0}
  let step=0
  // Deterministic variation of plus/minus 20 percent around the chosen RTT.
  // Step through all 21 offsets without using a random seed.
  const latency=()=>profile.rtt*(1+((step++*8)%21-10)/50)
  await simulated(100000,20,2,{latency},(sample,edge)=>exercise(sample,edge,profile))
}
main().catch(error=>{
  const line=error.stack?.match(/(?:traffic|volume|network|cluster|remote|receipts)\.[cm]js:\d+/)?.[0]||'unknown'
  console.error('模拟网络与回执测试未通过',line)
  process.exitCode=1
})
