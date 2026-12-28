// Opt-in. Create a disposable database, temporary credentials, an HTTP service and synthetic PNGs.
const {request}=require('node:http')
const {setTimeout:delay}=require('node:timers/promises')
const {isDeepStrictEqual}=require('node:util')
const assert=require('node:assert/strict')
const {day,id}=require('./tenant.cjs')
const {picture}=require('./recovery-volume.cjs')
const {load,round,phase}=require('./volume.cjs')
const {stats}=require('./load.cjs')
const MiB=1024*1024
let stage='准备隔离集群'

async function metrics(sample){
  const res=await sample.control()
  assert.equal(res.status,200)
  const body=res.bytes.toString()
  function value(name){
    const number=Number(new RegExp('^goldledger_'+name+' ([0-9.]+)$','m').exec(body)?.[1])
    assert.ok(Number.isFinite(number))
    return number
  }
  return {active:value('http_active'),busy:value('pool_open')-value('pool_idle'),waiting:value('pool_waiting'),
    poolErrors:value('pool_errors_total'),loopP99:round(1000*value('event_loop_delay_p99_seconds')),
    rss:round(value('memory_rss_bytes')/MiB),peak:round(value('memory_peak_rss_bytes')/MiB)}
}

function paused(sample,index,path,body){
  const site=new URL(sample.env.GOLD_PUBLIC_ORIGIN)
  let req
  const response=new Promise((resolve,reject)=>{
    req=request({host:'127.0.0.1',port:sample.env.PORT,agent:false,
      method:body?'POST':'GET',path:'/api/'+path,headers:{Host:site.host,
        'X-Forwarded-Host':site.host,'X-Forwarded-Proto':'https','X-Forwarded-For':'192.0.2.'+(index+1),
        Authorization:'Bearer '+sample.actors[index].token,
        ...(body?{'Content-Type':'application/json','Content-Length':body.length}:{})}},reply=>{
      reply.on('error',()=>{})
      reply.pause()
      resolve(reply)
    })
    req.on('error',()=>reject(Error('隔离连接中断')))
    req.setTimeout(40000,()=>req.destroy())
    if(body)req.write(body.subarray(0,8192))
    else req.end()
  })
  response.catch(()=>{})
  return {
    response,
    stop:()=>req.destroy(),
    async finish(){
      if(body)req.end(body.subarray(8192))
      const reply=await response
      const chunks=[]
      for await(const chunk of reply)chunks.push(chunk)
      return {status:reply.statusCode,bytes:Buffer.concat(chunks)}
    }
  }
}

async function until(test){
  const stop=performance.now()+10000
  while(!await test()){
    assert.ok(performance.now()<stop)
    await delay(30)
  }
}

async function observe(sample,task){
  const state={running:true,errors:0}
  const queries=[],lag=[],heap=[]
  async function monitor(probe,times){
    while(state.running){
      const before=performance.now()
      try{await probe()}catch{state.errors++}
      times.push(performance.now()-before)
      await delay(30)
    }
  }
  const tracking=Promise.all([
    monitor(async()=>{
      const reply=await sample.request(5,'ledger/summary')
      assert.equal(reply.status,200)
      assert.equal(JSON.parse(reply.bytes).rows.length,50)
    },queries),
    monitor(async()=>{heap.push(await metrics(sample))},lag)
  ])
  const start=performance.now()
  try{
    return await task()
  }finally{
    state.running=false
    await tracking
    const end=await metrics(sample)
    phase('concurrent',{stage,ms:round(performance.now()-start),queries:queries.length,
      summary:stats(queries),probes:lag.length,probeMax:stats(lag).max,
      maxLoopP99:Math.max(end.loopP99,...heap.map(p=>p.loopP99)),rssMiB:end.rss,
      peakMiB:end.peak,poolErrors:end.poolErrors,errors:state.errors})
    assert.equal(state.errors+end.poolErrors,0)
    assert.ok(end.peak<1536)
  }
}

async function exercise(sample){
  const {request:send,summary}=sample
  const single=async(revision,w)=>{
    const response=await send(2,'ledger',{operationId:id(),revision,action:'create',t:2,d:day,a:0,b:0,w})
    assert.equal(response.status,200)
    return JSON.parse(response.bytes)
  }
  const first=await single(summary.revision,12)
  const reference=first.row.id
  const pictures=[]
  for(const [w,h] of [[2048,1536],[2048,1536],[1536,1200]])pictures.push(await picture(w,h))
  const files=pictures.map(p=>p.file)
  const bodies=revision=>[0,1].map(()=>Buffer.from(JSON.stringify({
    operationId:id(),revision,reference,action:'attach',payment:-1,files
  })))
  stage='慢速收取两份大图'
  const previous=bodies(first.revision)
  assert.ok(previous[0].length>30*MiB&&previous[0].length<32*MiB)
  phase('upload-input',{bytes:previous[0].length,files:files.length,users:sample.actors.length,...await metrics(sample)})
  const pending=previous.map((body,i)=>paused(sample,i,'ledger',body))
  try{
    // Two unfinished requests plus the metrics scrape. No ledger lock or checked-out connection.
    await until(async()=>{
      const status=await metrics(sample)
      return status.active===3&&status.busy===0&&status.waiting===0
    })
    const denied=paused(sample,3,'ledger',previous[0])
    try{assert.equal((await denied.response).statusCode,429)}finally{denied.stop()}
    const small=await single(first.revision,17)
    assert.equal(small.revision,first.revision+1)
    phase('paused',{held:2,third:429,checkedOut:0,ordinaryWrite:200})
    stage='普通保存后迟到的两份图片'
    const result=await observe(sample,()=>Promise.all(pending.map(p=>p.finish())))
    assert.deepEqual(result.map(r=>r.status),[409,409])
    assert.equal((await sample.target.manager.query('SELECT 1 FROM originals')).rowCount,0)
  }finally{for(const item of pending)item.stop()}
  stage='同一版本的两份大图'
  const current=bodies(first.revision+1)
  const submit=i=>send(i,'ledger',current[i],{raw:true,timeout:45000})
  const result=await observe(sample,()=>Promise.all([submit(0),submit(1)]))
  assert.deepEqual(result.map(r=>r.status).sort(),[200,409])
  const winner=result.findIndex(r=>r.status===200)
  const saved=JSON.parse(result[winner].bytes)
  assert.equal(saved.row.files.length,3)
  stage='原样重试已保存的正文'
  const replay=await observe(sample,()=>submit(winner))
  assert.equal(replay.status,200)
  assert.ok(isDeepStrictEqual(JSON.parse(replay.bytes),saved))
  stage='二进制原图并发读取'
  const asset=i=>'originals/'+saved.row.files[i].asset+'/bytes'
  const downloads=await observe(sample,()=>Promise.all([0,1,2,0].map((k,j)=>send(j,asset(k)))))
  for(const [i,reply] of downloads.entries()){
    assert.equal(reply.status,200)
    assert.ok(reply.bytes.equals(pictures[i%3].data))
  }
  stage='慢速下载和取消'
  const held=[0,1,2,3].map(actor=>paused(sample,actor,asset(0)))
  let fifth
  try{
    const replies=await Promise.all(held.map(p=>p.response))
    assert.ok(replies.every(r=>r.statusCode===200))
    const status=await metrics(sample)
    assert.ok(status.active>=5)
    fifth=await send(4,asset(0))
    phase('slow-download',{active:status.active-1,extraStatus:fifth.status,peakMiB:(await metrics(sample)).peak})
    held[0].stop()
    await until(async()=> (await metrics(sample)).active===4)
    const usable=await send(4,asset(0))
    assert.equal(usable.status,200)
    assert.ok(usable.bytes.equals(pictures[0].data))
    const complete=await held[1].finish()
    assert.ok(complete.bytes.equals(pictures[0].data))
  }finally{for(const item of held)item.stop()}
  await until(async()=> (await metrics(sample)).active===1)
  const latest=JSON.parse((await send(0,'ledger/summary')).bytes)
  assert.equal(latest.revision,summary.revision+3)
  assert.equal(latest.entries,summary.entries+2)
  assert.equal(latest.balances[0],summary.balances[0]+29)
  const audit=await sample.audit()
  assert.equal(audit.files,3)
  assert.equal(fifth.status,429)
}

async function main(){
  const t={cleanup:[],after(fn){this.cleanup.push(fn)}}
  try{
    const entries=Number(process.env.GOLD_LOAD_ROWS||100000)
    assert.ok(Number.isInteger(entries)&&entries>=10000&&entries<=1000000)
    const sample=await load(t,entries,6)
    try{await exercise(sample)}finally{await sample.stop()}
  }finally{for(const fn of t.cleanup)await fn()}
}
main().catch(error=>{
  const line=error.stack?.match(/(?:upload-volume|cluster|volume|http-fixture)\.cjs:\d+/)?.[0]||'unknown'
  console.error('原图并发测试未通过',stage,line)
  process.exitCode=1
})
