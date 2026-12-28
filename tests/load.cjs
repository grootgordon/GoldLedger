const assert=require('node:assert/strict')
const {load,round,phase}=require('./volume.cjs')
const {id}=require('./tenant.cjs')
const {setTimeout:delay}=require('node:timers/promises')

function stats(values){
  const ordered=values.slice().sort((a,b)=>a-b)
  const pct=n=>round(ordered[Math.max(0,Math.ceil(n*ordered.length)-1)]||0)
  return {mean:round(values.reduce((sum,n)=>sum+n,0)/(values.length||1)),p50:pct(.5),p95:pct(.95),p99:pct(.99),max:pct(1)}
}
function samples(){
  const items=new Map()
  const first=performance.now()
  let failed=0,conflicts=0,requests=0
  function add(label,time,status=200){
    if(!items.has(label))items.set(label,{values:[],codes:{}})
    const record=items.get(label)
    record.values.push(time)
    record.codes[status]=(record.codes[status]||0)+1
    requests++
    if(status===409)conflicts++
    else if(status!==200)failed++
  }
  function emit(name,extra={}){
    phase(name,{...extra,requests,failed,conflicts,ms:round(performance.now()-first)})
    for(const [route,r] of items)phase('timing',{scenario:name,route,n:r.values.length,...stats(r.values),codes:r.codes})
    return failed
  }
  return {add,emit}
}
const dates={from:'2025-01-01',to:'2025-12-31'}
const month={from:'2025-12-01',to:dates.to}
const positive=(value,def,max)=>{const n=Number(value||def);assert.ok(Number.isInteger(n)&&n>0&&n<=max);return n}
function spec(key,state) {
  const {revision,entries}=state
  switch(key%20){
    case 0:case 4:case 9:case 14:return ['summary','ledger/summary']
    case 1:case 5:case 7:case 10:case 15:return ['revision','revision']
    case 2:case 18:return ['page','ledger/page/'+revision+'/'+Math.max(100,entries-150)+'/50']
    case 3:case 13:return ['entry','ledger/entry/'+revision+'/'+(entries-83)]
    case 6:return ['search','search',{revision,t:0,status:'dueOut',limit:50}]
    case 8:return ['report','report',{revision,...month}]
    case 11:return ['rare','search',{revision,q:'特定样本'}]
    case 12:return ['search','search',{revision,card:2,q:'供应2'}]
    case 16:return ['absent','search',{revision,q:'未匹配样本'}]
    case 17:return ['export','export',{revision,...dates}]
    default:return ['year','report',{revision,...dates}]
  }
}

async function explain(snapshot){
  const sql=snapshot.target.manager
  const queries={
    'recent':'SELECT document FROM entries WHERE seq>=$1 AND seq<$2 ORDER BY seq',
    'absent':"SELECT seq FROM entry_facts WHERE seq<$2 AND seq>=$1 AND (position('未匹配样本' in lower(reference))>0"+
      " OR position('未匹配样本' in lower(note))>0) ORDER BY seq DESC LIMIT 51",
    'indexed':"SELECT seq FROM entry_facts WHERE seq<$2 AND seq>=$1 AND "+
      "seq IN (SELECT seq FROM entry_terms WHERE terms @> ARRAY['未匹配','匹配样','配样本']) AND "+
      "(position('未匹配样本' in lower(reference))>0 OR position('未匹配样本' in lower(note))>0) ORDER BY seq DESC LIMIT 51",
    'period':"SELECT kind,count(*),sum(weight),sum(total) FROM entry_facts WHERE day>='2025-12-01' GROUP BY kind",
    'days':"SELECT kind,sum(valid_count),sum(weight),sum(amount),sum(settled) FROM daily_facts WHERE day>='2025-01-01' GROUP BY kind"
  }
  for(const [label,sqlText] of Object.entries(queries)){
    const params=sqlText.includes('$1')?[label==='recent'?snapshot.summary.entries-50:0,snapshot.summary.entries]:[]
    const [{Plan:root,'Execution Time':ms}]=(await sql.query(
      'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+sqlText,params)).rows[0]['QUERY PLAN']
    const nodes=[]
    function walk(p){
      nodes.push([p['Node Type'],p['Index Name']||'',p['Actual Rows'],p['Rows Removed by Filter']||0])
      for(const child of p.Plans??[])walk(child)
    }
    walk(root)
    phase('plan',{label,ms:round(ms),hit:root['Shared Hit Blocks'],read:root['Shared Read Blocks'],nodes})
  }
}
async function collect(sample){
  const values=String((await sample.control()).bytes)
  const get=key=>Number(new RegExp('^goldledger_'+key+' ([0-9.]+)$','m').exec(values)?.[1])
  return {rssMiB:round(get('memory_rss_bytes')/1024/1024),heapMiB:round(get('memory_heap_bytes')/1024/1024),
    pool:get('pool_open'),poolErrors:get('pool_errors_total'),loopP99:round(get('event_loop_delay_p99_seconds')*1000)}
}

function sampler(sample) {
  let stopped=false,peak=0,active=0,ticks=0,contention=0
  const finished=(async()=>{
    while(!stopped){
      const {rows:[entry]}=await sample.lab.admin.query(
        "SELECT count(*) FILTER(WHERE state='active')::int AS active,"+
        " count(*) FILTER(WHERE wait_event_type='Lock')::int AS queued "+
        "FROM pg_stat_activity WHERE datname=$1 AND usename=$2",[sample.target.database,sample.target.service.user])
      ticks++
      if(entry.queued>0)contention++
      active=Math.max(active,entry.active)
      peak=Math.max(peak,entry.queued)
      await delay(25)
    }
  })()
  return async()=>{stopped=true;await finished;return {ticks,contention,peak,active}}
}
async function read(sample,index,key,state,metrics,mutable=false) {
  let [tag,path,body]=spec(key,state)
  if(tag==='export'&&index!==0){
    tag='summary'
    path='ledger/summary'
    body=undefined
  }
  const before=performance.now()
  let reply
  try{reply=await sample.request(index,path,body)}
  catch{metrics.add(tag,performance.now()-before,0);return}
  const elapsed=performance.now()-before
  metrics.add(tag,elapsed,reply.status)
  if(reply.status!==200){
    if(reply.status===409)assert.ok(mutable)
    return
  }
  const value=JSON.parse(reply.bytes)
  if(mutable&&(tag==='revision'||tag==='summary'))assert.ok(value.revision>=state.revision)
  else assert.equal(value.revision,state.revision)
  if(tag==='summary'||tag==='page')assert.equal(value.rows.length,50)
  if(tag==='rare')assert.deepEqual(value.rows.map(row=>row.i),[11])
  if(tag==='absent')assert.equal(value.rows.length,0)
  if(tag==='search')assert.ok(value.rows.length>0&&value.rows.length<=50)
  if(tag==='entry')assert.equal(value.row.i,state.entries-83)
  if(tag==='year'){
    assert.equal(value.counts.reduce((a,b)=>a+b,0)+value.voided,sample.summary.entries)
    assert.equal(value.closingMg,sample.summary.balances.reduce((a,b)=>a+b,0))
  }
  if(tag==='export')assert.equal(value.csv.split('\n').length,1002)
}

async function exercise(sample,options) {
  const {users,rounds,mode}=options
  const {summary,actors,request}=sample
  let failures=0
  await explain(sample)
  const warm=samples()
  for(let pass=0;pass<2;pass++)
    await Promise.all(actors.map((_,index)=>read(sample,index,index+pass*7,summary,warm)))
  failures+=warm.emit('warm',await collect(sample))
  if(mode!=='soak'){
    const reads=samples()
    const locks=sampler(sample)
    try{
      for(let tick=0;tick<rounds;tick++)await Promise.all(actors.map((_,i)=>
        read(sample,i,tick*7+i,summary,reads)))
    }finally{
      failures+=reads.emit('read',{locks:await locks(),...await collect(sample)})
    }
    const yearly={revision:summary.revision,...dates}
    const exports=samples()
    let before,count=0,pages=0,bytes=0
    const full=performance.now()
    do{
      const start=performance.now()
      const reply=await request(0,'export',{...yearly,before})
      exports.add('page',performance.now()-start,reply.status)
      assert.equal(reply.status,200)
      const page=JSON.parse(reply.bytes)
      assert.equal(page.revision,summary.revision)
      const lines=page.csv.split('\n').filter(Boolean)
      count+=lines.length-(pages?0:1)
      bytes+=Buffer.byteLength(page.csv)
      assert.ok(!before||before>page.before)
      before=page.before
      pages++
    }while(before>0)
    assert.equal(count,summary.entries)
    failures+=exports.emit('export',{rows:count,pages,bytes,fullMs:round(performance.now()-full)})
  }
  if(mode==='read'){assert.equal(failures,0);return}
  const state={revision:summary.revision,entries:summary.entries,balances:summary.balances.slice()}
  const history=[]
  const writes=samples()
  async function save(i,entry,metrics) {
    const begin=performance.now()
    let res
    try{res=await request(i,'ledger',entry)}
    catch(error){
      metrics.add('write',performance.now()-begin,0)
      throw error
    }
    const elapsed=performance.now()-begin
    metrics.add('write',elapsed,res.status)
    if(res.status===409)return null
    assert.equal(res.status,200,'写入响应异常')
    const result=JSON.parse(res.bytes)
    assert.equal(result.revision,state.revision+1)
    if(entry.scope){
      assert.equal(result.operationId,entry.operationId)
      assert.deepEqual(result.before,state)
      assert.ok(Number.isInteger(result.documentNumber))
    }
    assert.equal(result.row.i,state.entries)
    assert.equal(result.row.w,entry.w)
    history.push({entry,index:i,result})
    return {result}
  }
  const total=mode==='soak'?Number.POSITIVE_INFINITY:rounds
  const stopAt=performance.now()+options.minutes*60000
  let tick=0,memory=0,previous=Date.now(),maxGapMs=0
  const locks=sampler(sample)
  try{do{
    const start=performance.now()
    const now=Date.now()
    maxGapMs=Math.max(maxGapMs,now-previous)
    previous=now
    const writer=tick%users
    const entry={action:'create',t:2,a:0,b:0,d:'2026-01-02',w:tick%30+1,operationId:id(),scope:{names:['库存','库存'],mode:'direct'}}
    const jobs=actors.map((_,index)=>{
      if(index===writer)return save(index,entry,writes)
      const key=mode==='soak'?(tick+index)%7<5?1:(tick+index)%2===0?4:6:(tick*7+index)%20
      return read(sample,index,key,state,writes,true)
    })
    // Wait for every in-flight response before counting failures or checking the ledger.
    const settled=await Promise.allSettled(jobs)
    const failed=settled.find(item=>item.status==='rejected')
    if(failed)throw failed.reason
    const accepted=settled[writer].value
    assert.ok(accepted)
    state.revision++
    state.entries++
    state.balances[0]+=entry.w
    assert.deepEqual(accepted.result.balances,state.balances)
    tick++
    if(mode==='soak'){
      if(tick%60===0){
        const point=await collect(sample)
        phase('minute',{tick,...point})
        memory=Math.max(memory,point.rssMiB)
      }
      await delay(Math.max(0,1000-(performance.now()-start)))
    }
  }while(tick<total&&(mode!=='soak'||performance.now()<stopAt))}
  finally{
    try{
      const counters={locks:await locks(),...await collect(sample)}
      failures+=writes.emit(mode==='soak'?'soak':'mixed',{ticks:tick,maxGapMs,memory,...counters})
    }catch(error){
      writes.emit(mode==='soak'?'soak':'mixed',{ticks:tick,maxGapMs,memory,monitorError:true})
      throw error
    }
  }
  if(mode!=='soak'){
    const contention=samples()
    for(let n=0;n<10;n++){
      const accepted=(await Promise.all(actors.map((_,i)=>save(i,
        {action:'create',operationId:id(),revision:state.revision,t:2,a:0,b:0,d:'2026-01-02',w:i+2},contention)))).filter(Boolean)
      assert.equal(accepted.length,1)
      state.revision++
      state.entries++
      state.balances[0]+=accepted[0].result.row.w
      assert.deepEqual(accepted[0].result.balances,state.balances)
    }
    failures+=contention.emit('simultaneous',{expectedConflicts:(users-1)*10})
  }
  const retry=samples()
  for(const {entry,index,result} of history.slice(-Math.min(100,history.length))){
    const start=performance.now()
    const res=await request(index,'ledger',entry)
    retry.add('sameID',performance.now()-start,res.status)
    assert.equal(res.status,200)
    assert.deepEqual(JSON.parse(res.bytes),result)
  }
  failures+=retry.emit('retry')
  const final=JSON.parse((await request(0,'ledger/summary')).bytes)
  assert.deepEqual({entries:final.entries,revision:final.revision,balances:final.balances},state)
  assert.equal(final.entries-summary.entries,history.length)
  for(const key of ['dueIn','dueOut','overpaid','unpriced'])assert.equal(final[key],summary[key])
  await sample.audit()
  assert.equal(failures,0)
}

async function main(){
  const entries=positive(process.env.GOLD_LOAD_ROWS,100000,1000000)
  const users=positive(process.env.GOLD_LOAD_USERS,20,50)
  const rounds=positive(process.env.GOLD_LOAD_ROUNDS,60,1000)
  const minutes=positive(process.env.GOLD_LOAD_MINUTES,30,180)
  const mode=process.env.GOLD_LOAD_MODE||'all'
  assert.ok(['read','all','soak'].includes(mode)&&entries>=10000&&users>=2)
  const options={entries,users,rounds,minutes,mode}
  phase('parameters',options)
  const context={cleanup:[],after(fn){this.cleanup.push(fn)}}
  try{
    const sample=await load(context,entries,users)
    try{await exercise(sample,options)}
    catch(error){
      phase('failedRun',{audit:'diagnostic'})
      try{await sample.audit()}catch{phase('failedRun',{audit:'unavailable'})}
      throw error
    }finally{await sample.stop()}
  }finally{for(const fn of context.cleanup)await fn()}
}
if(require.main===module)main().catch(error=>{
  const line=error.stack?.match(/(?:load|volume|production|cluster|http-fixture)\.cjs:\d+/)?.[0]||'unknown'
  console.error('合成负载验收未通过',line,typeof error.code==='string'&&/^[A-Z0-9_]+$/.test(error.code)?error.code:'')
  process.exitCode=1
})
module.exports={stats,samples,collect,read,spec}
