// Disposable loopback demonstration. No connection string, token or port argument is accepted.
'use strict'
const assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto')
const {execFile}=require('node:child_process')
const {promisify}=require('node:util')
const {fstatSync,existsSync}=require('node:fs')
const {mkdtemp,appendFile,rm,stat}=require('node:fs/promises')
const {join,dirname,resolve}=require('node:path')

const mode=process.argv[2]
const pairedTest=mode==='--desk-check'
const native=mode==='--desk'||pairedTest
const check=mode==='--check'||mode==='--check-browser'
const endpoint=fd=>{const file=fstatSync(fd);return file.isFIFO()||file.isSocket()}
if(process.argv.length!==3||(!native&&!check&&mode!=='--browser')||native&&(!endpoint(0)||!endpoint(1))){
  process.stderr.write('请用演示应用打开，或运行 npm run demo:browser。\n')
  process.exit(2)
}
process.umask(0o077)
process.chdir(resolve(__dirname,'..'))
const paths=[dirname(process.execPath),'/usr/lib/postgresql/17/bin','/opt/local/bin','/opt/homebrew/opt/postgresql@17/bin',
  '/usr/local/opt/postgresql@17/bin','/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin']
for(const key of Object.keys(process.env))delete process.env[key]
Object.assign(process.env,{PATH:paths.join(':'),LANG:'en_US.UTF-8',LC_ALL:'C',TZ:'Asia/Shanghai',CHECKPOINT_DISABLE:'1'})
const exec=promisify(execFile)
const id=()=>randomBytes(16).toString('hex')
const card='门店库存'
const accounts=['门店管理','外出记账','柜台送审']
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
const deposit=(mode,w)=>({action:'create',t:2,a:0,b:0,w,d:day,operationId:id(),scope:{names:[card,card],mode}})
let step=0,ending=false
let finish
const closed=new Promise(resolve=>{finish=()=>{ending=true;resolve()}})
for(const event of ['SIGTERM','SIGINT','SIGHUP'])process.on(event,finish)
if(native){
  process.stdin.on('error',finish).on('end',finish).resume()
  process.stdout.on('error',finish)
}
function stage(index){
  if(ending)throw Error('closed')
  step=index
  if(native)process.stdout.write(JSON.stringify({stage:index})+'\n')
}
function failed(error){
  const line=/local\.cjs:(\d+)/.exec(error?.stack)?.[1]||'-'
  process.stderr.write('演示未完成，步骤 '+step+'，检查行 '+line+'。\n')
  process.exitCode=1
}

async function seed(env,admin){
  const {send}=require('../tests/http-fixture.cjs')
  const people=[]
  async function api(path,token,body){
    const result=await send(env,'/api/'+path,{token,body,admin:path==='admin/operators'})
    assert.equal(result.status,200)
    return JSON.parse(result.bytes)
  }
  for(const username of accounts){
    const role=people.length?'editor':'owner',password=id()
    const {id:member}=await api('admin/operators',admin,{username,password,role})
    const {token}=await api('login',null,{username,password,device:'macOS'})
    people.push({username,password,token,member})
  }
  const [owner,writer,counter]=people.map(p=>p.token)
  const post=body=>api('ledger',owner,{operationId:id(),...body})
  const names=[card,'备用库存','青禾金料','春晓珠宝']
  const directory={names:[],profiles:[],links:[],labels:[],archived:[]}
  for(let i=0;i<4;i++){
    directory.names.push(names[i])
    directory.profiles.push({type:i<2?'本店':'公司',stock:i<2})
    directory.links.push([])
    await post({action:'directory',revision:i,directory,opening:[30000,5000,0,0].slice(0,i+1)})
  }
  const scope={names:[names[2],card],mode:'direct'}
  const saleScope={names:[card,card,names[3]],mode:'direct'}
  const buy=await post({action:'create',t:0,a:2,b:0,w:20000,d:day,price:500,material:'板料',scope})
  await post({action:'payment',reference:buy.row.id,payment:{amount:700000,by:'示例经办',method:'现金',time:day+' 09:10'},
    scope:{...scope,changes:1}})
  const sale=await post({action:'create',t:5,a:0,b:0,buyer:3,w:5000,d:day,price:640,
    scope:{...saleScope,debit:50000}})
  await post({action:'payment',reference:sale.row.id,payment:{amount:200000,by:'示例经办',to:'现金',time:day+' 10:20'},
    scope:{...saleScope,changes:1}})
  await post({action:'create',t:1,a:0,b:1,w:2000,d:day,scope:{names:[card,names[1]],mode:'direct',debit:45000}})
  await api('workflow',owner,{action:'policy',member:people[2].member,previous:'direct',mode:'approval',operationId:id()})
  const {ticket}=await api('ledger',counter,deposit('approval',500))
  async function validate(entries,weight,open){
    for(const [i,person] of people.entries()){
      const state=await api('ledger/summary',person.token)
      assert.equal(state.revision,entries+6)
      assert.equal(state.entries,entries)
      assert.deepEqual(state.balances,[weight-7000,7000,0,0])
      assert.equal(state.dueIn,120000)
      assert.equal(state.dueOut,300000)
      assert.equal(state.postingMode,i===2?'approval':'direct')
      assert.equal(state.workOpen,i===0?open:i===2)
    }
  }
  await validate(3,50000,true)
  const tasks=await api('workflow/open/0',owner)
  assert.equal(tasks.items.length,1)
  assert.equal(tasks.items[0].number,ticket.number)
  async function exercise(){
    const cmd={action:'approve',number:ticket.number,operationId:id()}
    await api('workflow',owner,cmd)
    await api('workflow',owner,cmd)
    await validate(4,50500,false)
    const entry=deposit('direct',1000)
    await api('ledger',writer,entry)
    await api('ledger',writer,entry)
    await validate(5,51500,false)
    const [a,b,c]=await Promise.all([api('ledger',owner,deposit('direct',2)),
      api('ledger',writer,deposit('direct',3)),api('ledger',counter,deposit('approval',5))])
    assert.notEqual(a.row.id,b.row.id)
    assert.equal(c.ticket.state,'pending')
    await validate(7,51505,true)
    await api('workflow',owner,{action:'approve',number:c.ticket.number,operationId:id()})
    await validate(8,51510,false)
  }
  if(mode!=='--check')for(const person of people)await api('logout',person.token,{})
  return {people,exercise}
}

const button=(page,name)=>page.getByRole('button',{name,exact:true}).first()
async function webLogin(page,origin,{username,password}){
  page.setDefaultTimeout(18000)
  const home=await page.goto(origin)
  assert.equal(home.status(),200)
  await button(page,'用账号密码').click()
  await page.locator('[name=username]').fill(username)
  await page.locator('[name=password]').fill(password)
  await button(page,'登录').click()
  await page.getByRole('heading',{level:1,name:'首页',exact:true}).waitFor()
  await page.locator('.identity strong:visible,.mobile-id:visible').filter({hasText:username}).first().waitFor()
  await page.evaluate(display=>{document.title='仅演示 · '+display+' · 黄金账户'},username)
}

async function browsers(origin,people){
  const {chromium}=require('playwright-core')
  const browser=await chromium.launch({channel:'chrome',headless:check,timeout:25000})
  try{
    browser.once('disconnected',finish)
    const pages=[]
    for(const person of [...people].reverse()){
      if(ending)return
      const page=await browser.newPage({viewport:null,locale:'zh-CN',timezoneId:'Asia/Shanghai'})
      pages.push(page)
      page.on('close',()=>{if(pages.length===people.length&&pages.every(item=>item.isClosed()))finish()})
      await webLogin(page,origin,person)
    }
    if(!check){
      process.stdout.write('三扇独立演示窗口已打开。关掉所有演示窗口即可清空数据。\n')
      await closed
    }
  }finally{await browser.close()}
}

async function pairedExercise(page,report){
  const net=grams=>page.locator('.total').filter({hasText:grams+' 克'}).first().waitFor()
  await net('50.500')
  await button(page,'记一笔').click()
  await page.getByText('存入（账外转入）',{exact:true}).click()
  await page.locator('[name=card]').selectOption('0')
  await page.locator('[name=weight]').fill('1')
  await button(page,'核对这一笔').click()
  await button(page,'确认记账').click()
  await button(page,'回首页').click()
  await net('51.500')
  report('posted')
  await net('51.625')
  report('verified')
}

// The second window is a real browser with a fresh, temporary profile. Only the
// explicit test flag drives form actions. Interactive launches stop after login.
async function companion(origin,person,box,report){
  const {chromium}=require('playwright-core')
  const browser=await chromium.launch({channel:'chrome',headless:pairedTest,timeout:25000})
  try{
    if(ending)return
    const page=await browser.newPage({viewport:pairedTest?{width:390,height:720}:null,
      locale:'zh-CN',timezoneId:'Asia/Shanghai'})
    const stopped=new Promise(resolve=>{
      browser.once('disconnected',resolve)
      page.once('close',resolve)
    })
    {
      const shell=await page.context().newCDPSession(page)
      const {windowId}=await shell.send('Browser.getWindowForTarget')
      const [left,top,width,height]=box
      await shell.send('Browser.setWindowBounds',{windowId,bounds:{left,top,width,height}})
      await shell.detach()
    }
    await webLogin(page,origin,person)
    report('open')
    if(pairedTest)await pairedExercise(page,report)
    await Promise.race([stopped,closed])
  }finally{await browser.close()}
}

async function desk(origin,people){
  const report=web=>{if(!ending)process.stdout.write(JSON.stringify({web})+'\n')}
  const commands=require('node:readline').createInterface({input:process.stdin})
  let active
  commands.on('line',line=>{
    if(ending||active||!/^open -?\d{1,5} -?\d{1,5} \d{3,4} \d{3,4}$/.test(line))return
    const box=line.split(' ').slice(1).map(Number)
    if(box[2]<350||box[2]>1600||box[3]<400||box[3]>5000){report('unavailable');return}
    active=companion(origin,people[1],box,report)
      .then(()=>report('closed'),()=>report('unavailable')).finally(()=>{active=null})
  })
  process.stdout.write(JSON.stringify({origin,passwords:people.map(p=>p.password)})+'\n')
  await closed
  commands.close()
  await active
}

async function run(){
  stage(1)
  const dir=await mkdtemp('/tmp/gl-demo-'),db=join(dir,'data')
  const t={cleanup:[],after(fn){this.cleanup.push(fn)}}
  let started=false
  try{
    const info=await stat(dir)
    assert.equal(info.mode&0o777,0o700)
    Object.assign(process.env,{HOME:dir,TMPDIR:dir,PGHOST:dir,PGUSER:'gl_demo',PGPORT:'55496',
      PGDATABASE:'postgres',GOLD_PG_CLUSTER_TEST:'1'})
    await exec('initdb',['-D',db,'-U','gl_demo','--encoding=UTF8','--no-locale','--no-sync','--auth-local=trust','--auth-host=reject'],{timeout:45000})
    await appendFile(join(db,'postgresql.conf'),"\nlisten_addresses = ''\nunix_socket_directories = '"+dir+
      "'\nunix_socket_permissions = 0700\nport = 55496\nmax_wal_size = '256MB'\nlog_min_error_statement = panic\n")
    stage(2)
    await exec('pg_ctl',['-D',db,'-l',join(dir,'pg.log'),'-w','start'],{timeout:70000})
    started=true
    const {cluster,deployTarget,runtimeTarget}=require('../tests/cluster.cjs')
    const lab=await cluster(t),target=await lab.fresh()
    await deployTarget(target,'init')
    await runtimeTarget(target,'grant')
    stage(3)
    const {config,production}=require('../tests/http-fixture.cjs')
    const {env,admin}=await config(t,target)
    const service=await production(env)
    service.child.once('close',finish)
    try{
      const {auditSnapshot}=require('../dist/server/db/audit.js')
      const {people,exercise}=await seed(env,admin)
      await auditSnapshot(target.manager,target.schema)
      stage(4)
      const edge=await require('../tests/traffic.cjs').bridge({env})
      try{
        if(native)await desk(edge.origin,people)
        else if(mode==='--check')await exercise()
        else await browsers(edge.origin,people)
      }finally{await edge.stop()}
      await auditSnapshot(target.manager,target.schema)
    }finally{await service.stop()}
  }finally{
    for(const fn of t.cleanup.reverse())try{await fn()}catch(error){failed(error)}
    if(started||existsSync(join(db,'postmaster.pid')))await exec('pg_ctl',['-D',db,'-m','fast','-w','stop'],{timeout:70000})
    await rm(dir,{recursive:true})
  }
  if(check)process.stdout.write('演示自检通过，临时服务、数据库和文件已清理。\n')
}
run().catch(failed).finally(()=>{if(native)process.stdin.destroy()})
