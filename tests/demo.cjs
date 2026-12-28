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
    return {login,close,password:data.passwords[1],origin:data.origin,passwords:data.passwords}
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

test('按演示步骤实点三个独立窗口，取消、通过、直接存入和复核都与速查数字相符',async t=>{
  const {chromium}=require('playwright-core')
  const lab=await open(t)
  const errors=[]
  let stage='打开示例账'
  const click=(page,name)=>page.getByRole('button',{name,exact:true}).first().click()
  const text=(page,name)=>page.getByText(name,{exact:true}).first().waitFor()
  async function home(page,grams,entries){
    await page.locator('.total').filter({hasText:grams+' 克'}).waitFor()
    await text(page,'共 '+entries+' 张业务单，含停用卡结存')
    assert.deepEqual(await page.locator('.amounts .number').allTextContents(),['1,200.00 元','3,000.00 元'])
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  }
  async function submit(page,value){
    await click(page,'记一笔')
    await page.getByText('存入（账外转入）',{exact:true}).click()
    const card=page.locator('[name=card]')
    const choice=card.locator('option').filter({hasText:/^门店库存\s/})
    await card.selectOption(await choice.getAttribute('value'))
    assert.match(await card.locator('option:checked').innerText(),/^门店库存\s/)
    await page.locator('[name=weight]').fill(value)
    await click(page,'核对这一笔')
    await click(page,'确认记账')
    await click(page,'回首页')
  }
  try{
    const browser=await chromium.launch({channel:'chrome',headless:true})
    try{
      const pages=[]
      for(const [name,width,height] of [['门店管理',1100,790],['外出记账',390,720],['柜台送审',340,660]]){
        const page=await browser.newPage({viewport:{width,height},locale:'zh-CN',timezoneId:'Asia/Shanghai'})
        page.setDefaultTimeout(15000)
        page.on('pageerror',()=>errors.push('脚本'))
        page.on('dialog',dialog=>{errors.push('对话框');void dialog.dismiss()})
        await page.goto(lab.origin)
        if(width===340)await click(page,'大字')
        await click(page,'用账号密码')
        await page.locator('[name=username]').fill(name)
        await page.locator('[name=password]').fill(lab.passwords[pages.length])
        await click(page,'登录')
        await page.locator('.identity strong:visible,.mobile-id:visible').filter({hasText:name}).first().waitFor()
        await home(page,'50.000',3)
        pages.push(page)
      }
      const [owner,writer,counter]=pages
      const all=(grams,entries)=>Promise.all(pages.map(page=>home(page,grams,entries)))
      stage='取消后重新核对'
      await click(owner,'查看待处理')
      await click(owner,'通过并入账')
      await click(owner,'再看看')
      await click(owner,'首页')
      await all('50.000',3)
      stage='通过后只增加一次'
      await click(owner,'查看待处理')
      await click(owner,'通过并入账')
      await click(owner,'确认通过并入账')
      await text(owner,'没有待处理的单据')
      await click(owner,'首页')
      await all('50.500',4)
      stage='外出直接存入'
      await submit(writer,'1')
      await all('51.500',5)
      stage='柜台查看处理记录'
      await click(counter,'我的提交')
      await text(counter,'已通过并入账')
      await click(counter,'首页')
      stage='改为事后复核'
      await click(owner,'我的')
      await click(owner,'审核与复核')
      await click(owner,'成员记账方式')
      const settings=owner.locator('section.panel').filter({hasText:'柜台送审 的记账方式'})
      await settings.locator('select').selectOption('review')
      await click(settings,'保存方式')
      await click(owner,'确认调整')
      await owner.locator('#message').filter({hasText:'记账方式已更新'}).waitFor()
      await click(owner,'首页')
      await text(counter,'先入账，后复核')
      stage='复核前后结存不变'
      await submit(counter,'0.200')
      await all('51.700',6)
      await click(owner,'查看待处理')
      await click(owner,'确认已复核')
      await click(owner,'确认复核')
      await text(owner,'没有待处理的单据')
      await click(owner,'处理记录')
      await text(owner,'已复核')
      await click(owner,'首页')
      await all('51.700',6)
      assert.equal(errors.length,0)
    }finally{await browser.close()}
    await lab.close()
  }catch(error){
    // No Playwright traces, paths, temporary endpoints or login strings in CI.
    const lines=Array.from(error.stack?.matchAll(/demo\.cjs:(\d+):\d+/g)||[],m=>m[1]).slice(0,2)
    throw Error('三人试记未通过　'+stage+'　检查行 '+lines.join('/'))
  }
})
