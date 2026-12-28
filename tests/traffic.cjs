// Local test bridge only. Never forward arbitrary URLs, origins or proxy headers.
const {createServer,request,Agent}=require('node:http')
const {once}=require('node:events')
const {setTimeout:delay}=require('node:timers/promises')
const assert=require('node:assert/strict')
const {load,phase,round}=require('./volume.cjs')
const {stats}=require('./load.cjs')

async function bridge(sample,options={}){
  const {port=0,latency=()=>0,onResponse=()=>{}}=options
  const site=new URL(sample.env.GOLD_PUBLIC_ORIGIN)
  const agent=new Agent({keepAlive:true,maxSockets:12})
  let host
  const server=createServer({maxHeaderSize:8192,headersTimeout:10000,requestTimeout:65000},(req,res)=>{
    if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host||
       !/^\/[A-Za-z0-9_./-]*$/.test(req.url)||req.url.includes('..')||req.url.includes('//')||
       !['GET','POST'].includes(req.method)){
      res.writeHead(403);res.end();return
    }
    const headers={Host:site.host,'X-Forwarded-Host':site.host,'X-Forwarded-Proto':'https','X-Forwarded-For':'192.0.2.81'}
    for(const key of ['authorization','content-type','content-length','content-encoding','sec-fetch-site','accept',
      'goldledger-revision','goldledger-return','goldledger-work'])
      if(req.headers[key]!==undefined)headers[key]=req.headers[key]
    if(req.headers.origin)headers.Origin=site.origin
    const rtt=Math.max(0,Math.min(3000,latency(req)))
    function handle(){
      if(res.destroyed)return
      const start=performance.now()
      const upstream=request({host:'127.0.0.1',port:sample.env.PORT,path:req.url,headers,method:req.method,agent},reply=>{
        const received=performance.now()
        onResponse(req.url,req.method,reply.statusCode,received-start)
        reply.once('error',()=>res.destroy())
        function write(){
          if(res.destroyed){reply.destroy();return}
          const responseHeaders={...reply.headers}
          delete responseHeaders.connection
          delete responseHeaders['keep-alive']
          res.writeHead(reply.statusCode,responseHeaders)
          reply.pipe(res)
        }
        if(rtt)setTimeout(write,rtt/2)
        else write()
      })
      upstream.setTimeout(60000,()=>upstream.destroy())
      upstream.on('error',()=>res.destroy())
      res.once('close',()=>{if(!res.writableFinished)upstream.destroy()})
      req.pipe(upstream)
    }
    req.on('error',()=>res.destroy())
    if(rtt)setTimeout(handle,rtt/2)
    else handle()
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  host='127.0.0.1:'+server.address().port
  const stop=async()=>{
    agent.destroy()
    await new Promise(done=>{server.close(done);server.closeAllConnections()})
  }
  return {origin:'http://'+host,stop}
}

function background(sample,reserved){
  const since=performance.now()
  const controller=new AbortController()
  const {signal}=controller
  const polls=[],refresh=[]
  let errors=0
  const wait=ms=>delay(ms,null,{signal}).catch(()=>{})
  const operations=sample.actors.map(async(_,index)=>{
    if(index<reserved)return
    let version=sample.summary.revision
    await wait((index-reserved)*53)
    while(!signal.aborted){
      try{
        const begin=performance.now()
        const latest=await sample.request(index,'revision')
        polls.push(performance.now()-begin)
        assert.equal(latest.status,200)
        const seen=JSON.parse(latest.bytes).revision
        assert.ok(seen>=version)
        if(seen>version){
          const start=performance.now()
          const result=await sample.request(index,'ledger/summary')
          refresh.push(performance.now()-start)
          assert.equal(result.status,200)
          const data=JSON.parse(result.bytes)
          assert.ok(data.revision>=seen&&data.rows.length===50)
          version=data.revision
        }
      }catch{errors++}
      await wait(1100+(index*83)%300)
    }
  })
  return async()=>{
    controller.abort()
    await Promise.all(operations)
    phase('background',{users:operations.length-reserved,ms:round(performance.now()-since),errors,
      revision:{n:polls.length,...stats(polls)},refresh:{n:refresh.length,...stats(refresh)}})
    assert.equal(errors,0,'后台版本读取或刷新有误')
  }
}

async function simulated(entries,users,reserved,options,exercise){
  assert.ok(Number.isInteger(entries)&&entries>=10000&&entries<=1000000)
  assert.ok(Number.isInteger(users)&&users>=reserved&&users<=50)
  const context={cleanup:[],after(fn){this.cleanup.push(fn)}}
  try{
    const sample=await load(context,entries,users)
    try{
      const edge=await bridge(sample,options)
      try{
        const end=background(sample,reserved)
        try{await exercise(sample,edge)}finally{await end()}
      }finally{await edge.stop()}
      await sample.audit()
    }finally{await sample.stop()}
  }finally{for(const fn of context.cleanup)await fn()}
}
module.exports={simulated,bridge,background}
