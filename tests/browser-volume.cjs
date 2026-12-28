// Real controls on two isolated browser pages, plus foreground peers against the production service.
// Only information about timing and counts leaves the synthetic fixture.
const {chromium}=require('playwright-core')
const {setTimeout:delay}=require('node:timers/promises')
const assert=require('node:assert/strict')
const {simulated}=require('./traffic.cjs')
const {stats}=require('./load.cjs')
const {phase,round}=require('./volume.cjs')
const {grams,decimal,netWeight}=require('../src/enterprise/domain.mjs')
let stage='初始化',iteration=0
const button=(page,name)=>page.getByRole('button',{name,exact:true}).first()
async function tick(page){
  return page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
}

async function connect(browser,origin,user,viewport,failed){
  const page=await browser.newPage({viewport,timezoneId:'Asia/Shanghai',locale:'zh-CN'})
  page.setDefaultTimeout(15000)
  page.on('pageerror',failed)
  page.on('dialog',async event=>{failed();await event.dismiss()})
  const request=await page.goto(origin)
  assert.equal(request.status(),200)
  await button(page,'用账号密码').click()
  await page.locator('[name=username]').fill(user.username)
  await page.locator('[name=password]').fill(user.password)
  await button(page,'登录').click()
  await page.getByRole('heading',{name:'首页',exact:true}).waitFor()
  await tick(page)
  assert.ok(await button(page,'记一笔').isEnabled())
  return page
}

// The second frame bounds when the first updated frame could have been painted.
// It cannot measure physical display latency or represent a device GPU.
async function arm(page){
  await button(page,'确认记账').evaluate(el=>{
    const end=()=>performance.timeOrigin+performance.now()
    el.addEventListener('click',()=>{
      const clock=window.saveTimes={start:end()}
      let action=false,receipt=false
      function check(){
        const progress=document.querySelector('#progress:not([hidden])')
        const saved=document.querySelector('.good h2')?.textContent==='已记账'
        if(!action&&(progress||saved)){
          action=true
          requestAnimationFrame(()=>clock.first=end())
        }
        if(!receipt&&saved){
          receipt=true
          clock.updated=!progress||progress.textContent.includes('正在更新结存')
          requestAnimationFrame(()=>clock.receipt=end())
        }
        if(saved&&!progress&&!document.querySelector('.workspace').inert){
          requestAnimationFrame(()=>clock.ready=end())
          return
        }
        requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    },{once:true,capture:true})
  })
}
async function watch(page,quantity,total,count){
  await page.evaluate(({quantity,total,count})=>{
    window.displayTime=0
    const sample=()=>{
      const after=document.querySelector('.hero .total')?.textContent
      const size=document.querySelector('.hero .hint')?.textContent
      const latest=document.querySelector('.entry .metric')?.textContent
      if(after!==total||latest!==quantity||!size?.includes('共 '+count+' 张业务单')){
        requestAnimationFrame(sample)
        return
      }
      requestAnimationFrame(()=>window.displayTime=performance.timeOrigin+performance.now())
    }
    requestAnimationFrame(sample)
  },{quantity,total,count})
}
async function scroll(page){
  await button(page,'流水').click()
  await page.getByText('本页 50 笔',{exact:true}).waitFor()
  await tick(page)
  const frames=await page.evaluate(async()=>{
    const top=Math.max(0,document.documentElement.scrollHeight-innerHeight)
    const samples=[]
    await new Promise(resolve=>{
      let previous=0,index=0
      function render(time){
        if(previous)samples.push(time-previous)
        previous=time
        window.scrollTo(0,Math.round((1-Math.cos(Math.PI*2*index/180))*top/2))
        if(index++<180)requestAnimationFrame(render)
        else resolve()
      }
      requestAnimationFrame(render)
    })
    return {top,samples}
  })
  assert.ok(frames.top>0&&frames.samples.length===180)
  const d=frames.samples
  phase('browser-scroll',{frames:d.length,over25:d.filter(n=>n>25).length,over50:d.filter(n=>n>50).length,
    fps:round(1000*d.length/d.reduce((a,b)=>a+b,0)),...stats(d)})
  await button(page,'首页').click()
}

async function exercise(sample,edge,profile){
  const browser=await chromium.launch({channel:'chrome',headless:true})
  let errors=0
  const failure=()=>{errors++}
  try{
    stage='两页登录'
    const a=await connect(browser,edge.origin,sample.actors[0],{width:375,height:735},failure)
    const b=await connect(browser,edge.origin,sample.actors[1],{width:1230,height:860},failure)
    const expected=sample.summary.balances.slice()
    const start=sample.summary.entries
    const rounds=Number(process.env.GOLD_BROWSER_ROUNDS||20)
    assert.ok(Number.isSafeInteger(rounds)&&rounds>=1&&rounds<=60)
    phase('browser',{chrome:browser.version(),rounds,entries:start,users:sample.actors.length})
    stage='滚动流水'
    await scroll(a)
    await button(a,'大字').click()
    for(const rtt of [0,200,500]){
      const series={feedback:[],acknowledged:[],ready:[],reader:[],home:[]}
      profile.rtt=rtt
      for(let index=0;index<rounds;index++){
        const weight=++iteration
        stage='填写存入'
        await button(a,'记一笔').click()
        await a.getByText('存入（账外转入）',{exact:true}).click()
        await a.locator('[name=card]').selectOption('0')
        await a.locator('[name=weight]').fill(decimal(weight))
        await button(a,'核对这一笔').click()
        expected[0]+=weight
        const total=grams(netWeight(expected))
        await arm(a)
        await watch(b,grams(weight),total,start+iteration)
        // Vary arrival relative to the other page's periodic request.
        await delay((index*127)%417)
        stage='等待回执、结存和另一个前台的余额与流水'
        await button(a,'确认记账').click()
        await a.waitForFunction(()=>window.saveTimes?.ready)
        const clock=await a.evaluate(()=>window.saveTimes)
        assert.ok(clock.updated&&clock.first>=clock.start&&clock.receipt>=clock.first&&clock.ready>=clock.receipt)
        assert.equal(profile.commits.length,iteration)
        series.feedback.push(clock.first-clock.start)
        series.acknowledged.push(clock.receipt-clock.start)
        series.ready.push(clock.ready-clock.start)
        await b.waitForFunction(()=>window.displayTime>0)
        const paint=await b.evaluate(()=>window.displayTime)
        const behind=paint-profile.commits.at(-1)
        assert.ok(behind>=0)
        series.reader.push(behind)
        stage='回首页核实刚记的重量'
        const back=button(a,'回首页')
        await back.evaluate(node=>node.addEventListener('click',()=>{window.homeAt=performance.now()},{once:true,capture:true}))
        await back.click()
        await a.waitForFunction(sum=>document.querySelector('.hero .total')?.textContent===sum,total)
        await tick(a)
        series.home.push(await a.evaluate(()=>performance.now()-window.homeAt))
        assert.equal(errors,0)
      }
      phase('browser-times',{rtt,jitter:rtt/5,n:rounds,errors,
        ...Object.fromEntries(Object.entries(series).map(([k,v])=>[k,stats(v)]))})
    }
    stage='最终核账'
    const final=JSON.parse((await sample.request(0,'ledger/summary')).bytes)
    assert.deepEqual(final.balances,expected)
    assert.equal(final.entries,start+iteration)
    assert.equal(final.revision,sample.summary.revision+iteration)
    assert.equal(profile.commits.length,iteration)
    assert.equal(profile.rejected,0)
    assert.equal(profile.summaries,2,'只有两次登录需要单独取首页')
    assert.equal(errors,0)
  }finally{await browser.close()}
}

async function main(){
  const profile={rtt:0,commits:[],rejected:0,summaries:0}
  let step=0
  const entries=Number(process.env.GOLD_LOAD_ROWS||100000)
  await simulated(entries,20,2,{
    latency:()=>profile.rtt*(1+((step++*8)%21-10)/50),
    onResponse(path,method,status){
      if(!path.startsWith('/api/'))return
      if(status!==200){profile.rejected++;return}
      if(path==='/api/ledger/summary')profile.summaries++
      if(path==='/api/ledger'&&method==='POST')profile.commits.push(performance.timeOrigin+performance.now())
    }
  },(sample,edge)=>exercise(sample,edge,profile))
}
main().catch(error=>{
  const line=error.stack?.match(/(?:browser-volume|traffic|volume|cluster)\.cjs:\d+/)?.[0]||'unknown'
  console.error('浏览器大账本测量失败',stage,iteration,line)
  process.exitCode=1
})
