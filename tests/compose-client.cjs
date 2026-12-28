const http=require('node:http')
const https=require('node:https')
const {readFileSync,writeFileSync}=require('node:fs')
const {join}=require('node:path')
const {randomBytes}=require('node:crypto')
const {crc32,deflateSync}=require('node:zlib')
const {setTimeout:delay}=require('node:timers/promises')
const assert=require('node:assert/strict')

const id=()=>randomBytes(16).toString('hex')
// Exercise the large JSON worker inside the production image without native test dependencies.
function makeImage(){
  const number=n=>{const bytes=Buffer.alloc(4);bytes.writeUInt32BE(n);return bytes}
  const chunk=(name,data)=>{
    const tagged=Buffer.concat([Buffer.from(name),data])
    return Buffer.concat([number(data.length),tagged,number(crc32(tagged))])
  }
  const side=320
  const rows=Array.from({length:side},()=>Buffer.concat([Buffer.of(0),randomBytes(3*side)]))
  const image=Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([number(side),number(side),Buffer.of(8,2,0,0,0)])),
    chunk('IDAT',deflateSync(Buffer.concat(rows))),chunk('IEND',Buffer.alloc(0))
  ])
  assert.ok(image.length>256*1024)
  return image.toString('base64')
}
async function smoke(){
  const [folder,cert,mode]=process.argv.slice(2)
  if(process.env.GOLD_COMPOSE_TEST!=='1'||!['write','verify','offline','recover'].includes(mode))throw Error()
  const admin=readFileSync(join(folder,'admin'),'utf8').trim()
  const metrics=readFileSync(join(folder,'metrics'),'utf8').trim()
  const ca=readFileSync(join(cert,'local.pem'))
  const mark=join(cert,'proof.json')
  async function call(path,{token,body,local=false,status=200,trust=true,headers={}}={}){
    const {code,data}=await new Promise((resolve,reject)=>{
      const transport=local?http:https
      const origin=local?'http://127.0.0.1:8788':'https://ledger.example.org'
      const request=transport.request({agent:false,hostname:'127.0.0.1',port:local?18788:18443,
        ...(!local&&{ca:trust?ca:undefined,servername:'ledger.example.org'}),
        method:body?'POST':'GET',path,headers:{...headers,Host:new URL(origin).host,Origin:origin,
          ...(token&&{Authorization:'Bearer '+token}),...(body&&{'Content-Type':'application/json'})}},response=>{
        const chunks=[]
        response.on('data',b=>chunks.push(b))
        response.on('error',reject)
        response.on('end',()=>resolve({code:response.statusCode,data:Buffer.concat(chunks)}))
      })
      request.setTimeout(12000,()=>request.destroy())
      request.on('error',reject)
      request.end(body?JSON.stringify(body):undefined)
    })
    if(code!==status){
      console.error('隔离 HTTP 检查失败',path.split('/').slice(0,3).join('/'),code,status)
      throw Error()
    }
    return data
  }
  const api=async(path,token,body,local=false)=>JSON.parse(await call('/api/'+path,{token,body,local}))
  if(mode==='offline'){
    await call('/livez',{local:true})
    await call('/readyz',{local:true,status:503})
    console.log('数据库中断时仍可探测服务，就绪检查拒绝放行')
    return
  }
  const deadline=Date.now()+40000
  for(;;){
    try{await call('/api/config');break}
    catch(error){if(Date.now()>deadline)throw error;await delay(300)}
  }
  await assert.rejects(call('/api/config',{trust:false}),{code:'DEPTH_ZERO_SELF_SIGNED_CERT'})
  await call('/readyz',{local:true})
  await call('/admin',{local:true})
  for(const path of ['/metrics','/api/admin/operators','/admin','/readyz'])await call(path,{token:admin,status:404})
  await call('/api/config',{local:true,status:404})
  await call('/metrics',{local:true,token:admin,status:401})
  await call('/api/admin/operators',{local:true,token:metrics,status:401})
  if(mode==='write'){
    const login={username:'模拟管理端',password:id()}
    await api('admin/operators',admin,{...login,role:'owner'},true)
    const {token}=await api('login',null,{...login,device:'macOS'})
    const {code}=await api('invitations',token,{username:'模拟记账端',role:'editor'})
    const {token:editor}=await api('join',null,{code,device:'Android'})
    const dir={names:['库存'],profiles:[{type:'本店',stock:true}],links:[[]],labels:[],archived:[]}
    await api('ledger',token,{operationId:id(),revision:0,action:'directory',opening:[2000],directory:dir})
    const purchase={operationId:id(),revision:1,action:'create',t:2,a:0,b:0,d:'2026-02-03',w:143}
    const added=await api('ledger',editor,purchase)
    const upload={operationId:id(),revision:2,action:'attach',reference:added.row.id,payment:-1,
      files:[{type:'测试凭证',src:'文件',bytes:'data:image/png;base64,'+makeImage()}]}
    const {summary,...result}=JSON.parse(await call('/api/ledger',{token:editor,body:upload,
      headers:{'GoldLedger-Return':'summary'}}))
    assert.deepEqual(summary,await api('ledger/summary',editor))
    assert.equal(summary.revision,3)
    const {members}=await api('workflow/open/0',token)
    const member=members.find(u=>u.username==='模拟记账端')
    assert.equal(member.mode,'direct')
    const policy={operationId:id(),action:'policy',member:member.id,previous:'direct',mode:'approval'}
    assert.deepEqual(await api('workflow',token,policy),{ok:true})
    const changed=JSON.parse(await call('/api/revision',{token:editor,
      headers:{'GoldLedger-Revision':'3','GoldLedger-Work':'direct.0'}}))
    assert.equal(changed.revision,3)
    assert.equal(changed.postingMode,'approval')
    const request={operationId:id(),action:'create',t:2,a:0,b:0,d:purchase.d,w:23,
      scope:{mode:'approval',names:['库存','库存']}}
    const queued=await api('ledger',editor,request)
    assert.equal(queued.ticket.state,'pending')
    assert.equal(queued.row,undefined)
    assert.deepEqual(queued.balances,[])
    const pending=await api('invitations',token,{username:'模拟新设备',role:'viewer'})
    writeFileSync(mark,JSON.stringify({login,token,editor,purchase,added,upload,result,invite:pending.code,request,queued,policy}),
      {mode:0o600,flag:'wx'})
  }
  const {login,token,editor,purchase,added,upload,result,invite,request,queued,policy}=JSON.parse(readFileSync(mark,'utf8'))
  let acting=editor
  if(mode==='recover'){
    for(const stale of [token,editor])await call('/api/revision',{token:stale,status:401})
    await call('/api/join',{body:{code:invite,device:'Windows'},status:401})
    acting=(await api('login',null,login)).token
  }else{
    assert.deepEqual(await api('ledger',editor,purchase),added)
    assert.deepEqual(await api('ledger',editor,upload),result)
    assert.deepEqual(await api('operations/'+upload.operationId,editor),result)
    assert.equal((await api('revision',token)).revision,3)
  }
  const book=await api('ledger/summary',acting)
  assert.equal(book.entries,1)
  assert.equal(book.revision,3)
  assert.deepEqual(book.balances,result.balances)
  const queue=await api('workflow/open/0',acting)
  assert.equal(queue.items.length,1)
  assert.equal(queue.items[0].state,'pending')
  assert.equal(queue.items[0].w,23)
  assert.equal(queue.items[0].number,queued.ticket.number)
  assert.equal(book.workOpen,true)
  if(mode!=='recover'){
    assert.deepEqual(await api('operations/'+request.operationId,editor),queued)
    assert.deepEqual(await api('ledger',editor,request),queued)
  }
  const check=revision=>call('/api/revision',{token:acting,
    headers:{'GoldLedger-Revision':String(revision)}}).then(JSON.parse)
  assert.deepEqual(await check(2),book)
  assert.deepEqual(await check(3),{revision:3})
  await call('/api/revision',{token:acting,headers:{'GoldLedger-Revision':'4'},status:409})
  const asset=result.row.files[0].asset
  const png=upload.files[0].bytes.split(',')[1]
  assert.deepEqual(await call('/api/originals/'+asset+'/bytes',{token:acting}),Buffer.from(png,'base64'))
  const values=String(await call('/metrics',{local:true,token:metrics}))
  assert.match(values,/goldledger_ready 1/)
  assert.ok([admin,token,editor,login.password,invite,metrics,asset,purchase.operationId].every(v=>!values.includes(v)))
  if(mode==='recover'){
    // An explicit renewal restores the same principal. Old credentials stay revoked.
    const {code}=await api('invitations',acting,{username:'模拟记账端',role:'editor',renew:true})
    const {token:newEditor}=await api('join',null,{code,device:'Android'})
    await call('/api/revision',{token:editor,status:401})
    assert.deepEqual(await api('operations/'+upload.operationId,newEditor),result)
    assert.deepEqual(await api('ledger',newEditor,purchase),added)
    assert.deepEqual(await api('ledger',newEditor,upload),result)
    assert.equal((await api('revision',acting)).revision,3)
    assert.deepEqual(await api('operations/'+request.operationId,newEditor),queued)
    assert.equal((await api('ledger/summary',newEditor)).postingMode,'approval')
    assert.deepEqual(await api('workflow',acting,policy),{ok:true})
    const approve={operationId:id(),action:'approve',number:queued.ticket.number}
    await call('/api/workflow',{token:newEditor,body:approve,status:403})
    assert.deepEqual(await api('workflow',acting,approve),{ok:true})
    assert.deepEqual(await api('workflow',acting,approve),{ok:true})
    const approved=await api('operations/'+request.operationId,newEditor)
    assert.equal(approved.ticket.state,'approved')
    assert.deepEqual(approved.balances,[2166])
    assert.deepEqual(await api('ledger',newEditor,request),approved)
    await api('workflow',acting,{...policy,operationId:id(),mode:'review',previous:'approval'})
    const next={...request,operationId:id(),scope:{...request.scope,mode:'review'},w:4}
    const saved=await api('ledger',newEditor,next)
    assert.equal(saved.ticket.state,'reviewing')
    assert.deepEqual(await api('ledger',newEditor,next),saved)
    const review={operationId:id(),action:'review',number:saved.ticket.number}
    await api('workflow',acting,review)
    await api('workflow',acting,review)
    const updated=await api('ledger/summary',acting)
    assert.equal(updated.entries,3)
    assert.equal(updated.revision,5)
    assert.deepEqual(updated.balances,[2170])
    assert.equal(updated.workOpen,false)
    const history=await api('workflow/history/0',newEditor)
    assert.deepEqual(history.items.map(d=>d.state),['reviewed','approved'])
    console.log('恢复后同一身份查原回执，旧申请批准一次，新单入账一次，重复处理结存不变')
  }
  console.log(mode==='recover'?'恢复后旧会话和邀请码无效，重新登录核账与原图一致':'隔离 HTTPS 双端记账、凭证、回执、余额、监控与入口隔离验证通过')
}
smoke().catch(()=>{console.error('隔离容器验收未通过，请检查当前阶段');process.exitCode=1})
