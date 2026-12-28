// Opt-in isolated recovery with actual encrypted transfer and service restart.
const {mkdtemp,writeFile,rm,mkdir,stat,readFile}=require('node:fs/promises')
const {execFile}=require('node:child_process')
const {randomBytes}=require('node:crypto')
const {promisify}=require('node:util')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const assert=require('node:assert/strict')
const sharp=require('sharp')
const {deployTarget,runtimeTarget}=require('./cluster.cjs')
const {config,production,send}=require('./http-fixture.cjs')
const {grantExporter}=require('../dist/server/ops/archiver.mjs')
const {auditSnapshot}=require('../dist/server/db/audit.js')
const {load,round,phase}=require('./volume.cjs')
const {collect,stats}=require('./load.cjs')
const {id,day,proof}=require('./tenant.cjs')

async function picture(width,height){
  const pixels=randomBytes(width*height*3)
  const data=await sharp(pixels,{raw:{width,height,channels:3}}).png({compressionLevel:0}).toBuffer()
  assert.ok(data.length<=10*1024*1024)
  return {data,file:{...proof,bytes:'data:image/png;base64,'+data.toString('base64')}}
}

async function measureImages(sample){
  const write=async command=>{
    const reply=await sample.request(0,'ledger',command)
    assert.equal(reply.status,200)
    return JSON.parse(reply.bytes)
  }
  const entry=await write({operationId:id(),revision:sample.summary.revision,action:'create',
    t:0,a:1,b:0,d:day,w:15,manual:true,total:4019})
  const reference=entry.row.id
  const payment=await write({operationId:id(),revision:entry.revision,action:'payment',
    reference,payment:{amount:1404,time:day+' 10:25',method:'现金',by:'经办甲'}})
  const files=[]
  let revision=payment.revision
  for(const [width,height] of [[768,512],[2048,1536]]){
    const {data,file}=await picture(width,height)
    const operationId=id()
    const command={operationId,revision,action:'attach',reference,payment:0,files:[file]}
    const start=performance.now()
    const result=await write(command)
    const elapsed=performance.now()-start
    assert.equal(result.revision,++revision)
    const check=await write(command)
    assert.deepEqual(check,result)
    const asset=result.row.pays[0].files.at(-1).asset
    files.push({data,asset,operationId,result})
    phase('upload',{bytes:data.length,body:Buffer.byteLength(JSON.stringify(command)),ms:round(elapsed),...await collect(sample)})
    for(const binary of [true,false]){
      const times=[]
      let size=0
      for(let n=0;n<5;n++){
        const before=performance.now()
        const reply=await sample.request(1,'originals/'+asset+(binary?'/bytes':''))
        times.push(performance.now()-before)
        assert.equal(reply.status,200)
        size=reply.bytes.length
        if(binary)assert.ok(reply.bytes.equals(data))
        else assert.ok(JSON.parse(reply.bytes).bytes===file.bytes)
      }
      phase(binary?'binary':'base64',{bytes:size,n:times.length,...stats(times),...await collect(sample)})
    }
  }
  await write({operationId:id(),revision,action:'void',reference,reason:'合成演练'})
  const summary=JSON.parse((await sample.request(0,'ledger/summary')).bytes)
  assert.equal(summary.revision,revision+1)
  for(const key of ['balances','dueIn','dueOut','overpaid','unpriced'])assert.deepEqual(summary[key],sample.summary[key])
  return {files,summary}
}

// Preserve three different business states across the same snapshot. A
// result lookup must still identify the original submitter after re-login.
async function fixtureWorkflow(sample,before){
  const call=async(member,path,body)=>{
    const reply=await sample.request(member,path,body)
    assert.equal(reply.status,200)
    return JSON.parse(reply.bytes)
  }
  const policy=async(member,mode)=>call(0,'workflow',{action:'policy',member:sample.actors[member].operator,
    operationId:id(),mode,previous:'direct'})
  await policy(1,'approval')
  await policy(2,'review')
  const scope={names:['供应1','库存'],mode:'approval'}
  const purchase={action:'create',operationId:id(),t:0,a:1,b:0,w:2500,d:day,price:560.125,scope}
  const application=await call(1,'ledger',purchase)
  assert.equal(application.ticket.state,'pending')
  const accept={action:'approve',number:application.ticket.number,operationId:id()}
  await call(0,'workflow',accept)
  const posted=await call(1,'operations/'+purchase.operationId)
  assert.equal(posted.ticket.state,'approved')
  assert.equal(posted.row.total,140031)
  const request={action:'payment',operationId:id(),reference:posted.row.id,scope:{...scope,changes:1},
    payment:{amount:47003,by:'模拟经办',time:day+' 11:30',method:'现金'}}
  const pending=await call(1,'ledger',request)
  assert.equal(pending.ticket.state,'pending')
  assert.deepEqual(pending.balances,[])
  const deposit={action:'create',operationId:id(),t:2,a:0,b:0,d:day,w:1500,
    scope:{names:['库存','库存'],mode:'review'}}
  const review=await call(2,'ledger',deposit)
  assert.equal(review.ticket.state,'reviewing')
  const terminal=[]
  for(const action of ['reject','withdraw']){
    const other={...request,operationId:id(),payment:{...request.payment,amount:100}}
    const response=await call(1,'ledger',other)
    const decide={action,number:response.ticket.number,operationId:id(),...(action==='reject'?{reason:'合成核对'}:{})}
    const actor=action==='withdraw'?1:0
    await call(actor,'workflow',decide)
    terminal.push({other,decide,actor,expected:action==='withdraw'?'withdrawn':'rejected'})
  }
  const summary=await call(0,'ledger/summary')
  assert.equal(summary.entries,before.entries+2)
  assert.equal(summary.revision,before.revision+2)
  assert.equal(summary.workOpen,true)
  assert.deepEqual(summary.balances,before.balances.map((n,i)=>i?n:n+4000))
  assert.equal(summary.dueOut,before.dueOut+140031)
  for(const k of ['dueIn','overpaid','unpriced'])assert.equal(summary[k],before[k])
  return {purchase,accept,posted,request,pending,deposit,review,terminal,summary}
}

async function completeWorkflow(request,actors,owner,work){
  const {purchase,accept,posted,pending,deposit,review,terminal,summary}=work
  const tokens=[owner]
  for(const actor of actors.slice(1,3)){
    assert.equal((await request('revision',actor.token)).status,401)
    const login=await request('login',null,{username:actor.username,password:actor.password})
    assert.equal(login.status,200)
    tokens.push(JSON.parse(login.bytes).token)
  }
  const call=async(member,path,body)=>{
    const reply=await request(path,tokens[member],body)
    assert.equal(reply.status,200)
    return JSON.parse(reply.bytes)
  }
  const items=(await call(0,'workflow')).items
  assert.equal(items.length,2)
  assert.equal(items.find(d=>d.number===review.ticket.number)?.state,'reviewing')
  const waiting=items.find(d=>d.number===pending.ticket.number)
  assert.equal(waiting.state,'pending')
  assert.equal(waiting.afterDue,93028)
  await call(0,'workflow',accept)
  assert.deepEqual(await call(1,'ledger',purchase),posted)
  assert.deepEqual(await call(1,'ledger',work.request),pending)
  assert.deepEqual(await call(2,'ledger',deposit),review)
  for(const {other,decide,actor,expected} of terminal){
    await call(actor,'workflow',decide)
    assert.equal((await call(1,'ledger',other)).ticket.state,expected)
  }
  assert.deepEqual(await call(0,'ledger/summary'),summary)
  for(const [action,number] of [['review',review.ticket.number],['approve',pending.ticket.number]]){
    const decision={action,number,operationId:id()}
    await call(0,'workflow',decision)
    await call(0,'workflow',decision)
  }
  const approved=await call(1,'ledger',work.request)
  assert.equal(approved.ticket.state,'approved')
  assert.equal(approved.row.pays.length,1)
  assert.equal(approved.row.pays[0].amount,47003)
  const after=await call(0,'ledger/summary')
  assert.equal(after.workOpen,false)
  assert.equal(after.revision,summary.revision+1)
  assert.equal(after.entries,summary.entries)
  assert.equal(after.dueOut,summary.dueOut-47003)
  assert.deepEqual(after.balances,summary.balances)
  assert.equal((await call(0,'workflow')).items.length,0)
  return after
}

async function exercise(t,sample){
  const {lab,target,actors}=sample
  const {files,summary:before}=await measureImages(sample)
  const work=await fixtureWorkflow(sample,before)
  const {summary}=work
  const root=await mkdtemp(join(tmpdir(),'gl-recovery-'))
  t.after(()=>rm(root,{recursive:true}))
  const [online,offline,archives,copy]=['send','receive','primary','replica'].map(name=>join(root,name))
  for(const path of [archives,copy])await mkdir(path,{mode:0o700})
  const credentials=async(object,as,name)=>{
    const file=join(root,name)
    const env=object.env(as)
    delete env.PGPASSWORD
    await writeFile(file,as.password+'\n',{flag:'wx',mode:0o600})
    return {...env,GOLD_PG_PASSWORD_FILE:file}
  }
  const plain={PATH:process.env.PATH}
  async function vault(env,...args) {
    const {stdout}=await promisify(execFile)(process.execPath,['server/ops/vault.mts',...args],{env,timeout:900000})
    return stdout.trim()
  }
  const reader=await lab.role('archive')
  await lab.admin.query('GRANT CONNECT ON DATABASE '+target.database+' TO '+reader.user)
  await grantExporter(target.manager,target.schema,reader.user)
  const source=await credentials(target,reader,'read')
  await vault(plain,'init',online,offline)
  const created=Date.now()
  const snapshot=await vault(source,'create',online,archives)
  assert.match(snapshot,/^ledger-\d{17}-[a-f0-9]{20}$/)
  const sealed=Date.now()
  const name=await vault(plain,'mirror',online,join(archives,snapshot),copy)
  assert.match(name,/^ledger-\d{17}-[a-f0-9]{20}$/)
  const replica=join(copy,name)
  const meta=JSON.parse(await readFile(join(replica,'receipt.json'),'utf8'))
  assert.equal((await stat(join(replica,'ledger.age'))).size,meta.bytes)
  await vault(plain,'status',online,copy)
  const ready=Date.now()
  phase('backup',{entries:summary.entries,revision:summary.revision,files:files.length,bytes:meta.bytes,
    createMs:sealed-created,copyAndCheckMs:ready-sealed,ageMs:ready-Date.parse(meta.created)})
  const later=await sample.request(0,'ledger',{action:'create',operationId:id(),t:2,a:0,b:0,d:day,w:15,revision:summary.revision})
  assert.equal(later.status,200)
  assert.equal(JSON.parse(later.bytes).revision,summary.revision+1)
  // Stop the source before opening the recovered copy. Its extra deposit
  // shares a revision with the later payment but must not appear there.
  await sample.stop()
  const start=Date.now()
  // This second database uses the same test host. It is empty and has its
  // own new service configuration. No real credentials or remote volumes.
  const blank=await lab.fresh()
  await lab.disconnect(blank.manager)
  const dest={...await credentials(blank,blank.credentials,'restore'),GOLD_RESTORE_TARGET:blank.database}
  await vault(plain,'verify',offline,replica)
  const verified=Date.now()
  await vault(dest,'restore',offline,replica)
  const restored=Date.now()
  await deployTarget(blank,'recover')
  await runtimeTarget(blank,'grant')
  const {env}=await config(t,blank)
  const app=await production(env)
  let completed
  try{
    const request=(path,token,body)=>send(env,'/api/'+path,{token,body,timeout:30000})
    assert.equal((await request('revision',actors[0].token)).status,401)
    const {username,password}=actors[0]
    const login=await request('login',null,{username,password})
    assert.equal(login.status,200)
    const {token}=JSON.parse(login.bytes)
    assert.deepEqual(JSON.parse((await request('ledger/summary',token)).bytes),summary)
    for(const {asset,data,result,operationId} of files){
      const reply=await request('originals/'+asset+'/bytes',token)
      assert.equal(reply.status,200)
      assert.ok(reply.bytes.equals(data))
      assert.deepEqual(JSON.parse((await request('operations/'+operationId,token)).bytes),result)
    }
    phase('recovery',{ageAtStartMs:start-Date.parse(meta.created),prepareAndVerifyMs:verified-start,
      restoreMs:restored-verified,loginAndCheckMs:Date.now()-restored,fullMs:Date.now()-start})
    completed=await completeWorkflow(request,actors,token,work)
  }finally{await app.stop()}
  const audit=await lab.connect(blank.credentials)
  await audit.query('SET search_path TO '+blank.schema)
  const checked=await auditSnapshot(audit,blank.schema)
  assert.deepEqual(checked,{version:8,entries:completed.entries,revision:completed.revision,files:files.length})
  phase('workflowRestored',{...checked,reviewed:1,approvedPayment:1,withdrawn:1,rejected:1})
  const final=await sample.audit()
  assert.equal(final.entries,summary.entries+1)
  assert.equal(final.revision,summary.revision+1)
}

async function main(){
  const t={cleanup:[],after(fn){this.cleanup.push(fn)}}
  try{
    const sample=await load(t,100000,20)
    try{await exercise(t,sample)}finally{await sample.stop()}
  }finally{for(const fn of t.cleanup)await fn()}
}
if(require.main===module)main().catch(error=>{
  const location=error.stack?.match(/(?:recovery-volume|load|volume|cluster|http-fixture)\.cjs:\d+/)?.[0]||'unknown'
  console.error('隔离大账本归档验收未通过',location)
  process.exitCode=1
})
module.exports={picture,measureImages}
