// Separate from the offline suite. Requires local PostgreSQL tools and Chrome.
// Poison inherited connection settings. The demo must create a new isolated cluster.
const {test}=require('node:test')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
const assert=require('node:assert/strict')
const {createInterface}=require('node:readline')
const {randomBytes}=require('node:crypto')
const {resolve}=require('node:path')

const script=resolve('demo/local.cjs')
const sentinel=randomBytes(16).toString('hex')
function start(args,stdin='pipe'){
  const child=spawn(process.execPath,[script,...args],{stdio:[stdin,'pipe','pipe'],
    env:{PATH:'/usr/bin:/bin',PGUSER:'unused',PGHOST:'/invalid',PGPORT:'1',PGDATABASE:'unused',
      GOLD_PG_SCHEMA:'invalid',PGPASSWORD:sentinel,PGSERVICE:'invalid',PGOPTIONS:'invalid',
      GOLD_DATABASE_URL:'invalid',GOLD_MIGRATION_URL:'invalid',GOLD_ADMIN_FILE:'/invalid',
      GOLD_SERVICE_ORIGIN:'https://invalid.example.org',GOLD_ADMIN_KEY:sentinel}})
  child.stdin?.on('error',()=>{})
  let errors='',stdout=''
  child.stderr.on('data',part=>{errors+=part})
  child.stdout.on('data',part=>{stdout+=part})
  const closed=once(child,'close')
  const done=async()=>{
    const [code,signal]=await closed
    assert.ok(!signal&&!stdout.includes(sentinel)&&!errors.includes(sentinel))
    return {code,stdout,errors}
  }
  return {child,done}
}

test('演示不接受连接参数、直接终端模式或外部凭据',async()=>{
  for(const args of [['--desk'],['--desk-check'],['--check','--database'],['--unknown']]){
    const {done}=start(args,'ignore')
    const result=await done()
    assert.equal(result.code,2)
    assert.ok(!result.stdout&&result.errors.startsWith('请用演示应用打开'))
  }
})

test('三位成员独立入账、批准、原操作重放和全账核对',async()=>{
  const result=await start(['--check']).done()
  assert.equal(result.code,0)
  assert.ok(result.stdout.startsWith('演示自检通过')&&!result.errors)
})

test('三个临时浏览器会话分别进入同一本新账，关闭后收回服务',async()=>{
  const result=await start(['--check-browser']).done()
  assert.equal(result.code,0)
  assert.ok(result.stdout.startsWith('演示自检通过')&&!result.errors)
})

async function open(t){
  const {child,done}=start(['--desk'])
  t.after(async()=>{child.stdin.end();await done()})
  const frames=createInterface({input:child.stdout})
  let next=1
  for await(const line of frames){
    let data
    try{data=JSON.parse(line)}catch{throw Error('演示响应不可读')}
    if(next<=4){assert.ok(data.stage===next++);continue}
    assert.ok(/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(data.origin))
    assert.ok(data.passwords.length===3&&new Set(data.passwords).size===3)
    const login=async password=>{
      const result=await fetch(data.origin+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({username:'外出记账',password,device:'Web'})})
      if(!result.ok){await result.body.cancel();return {status:result.status}}
      const {token}=await result.json()
      const get=await fetch(data.origin+'/api/ledger/summary',{headers:{Authorization:'Bearer '+token}})
      assert.equal(get.status,200)
      const page=await get.json()
      return {status:200,grams:page.balances.reduce((a,b)=>a+b),entries:page.entries}
    }
    async function close(){
      child.stdin.end()
      const result=await done()
      assert.ok(result.code===0&&!result.errors)
      await assert.rejects(fetch(data.origin+'/livez',{signal:AbortSignal.timeout(3000)}))
    }
    return {login,close,password:data.passwords[1]}
  }
  throw Error('演示启动未完成')
}

test('退出原生入口随即停止监听，重新打开时上次的凭据不可用',async t=>{
  const first=await open(t)
  const baseline={status:200,grams:50000,entries:3}
  assert.deepEqual(await first.login(first.password),baseline)
  await first.close()
  const next=await open(t)
  assert.ok(first.password!==next.password)
  assert.equal((await next.login(first.password)).status,401)
  assert.deepEqual(await next.login(next.password),baseline)
  await next.close()
})
