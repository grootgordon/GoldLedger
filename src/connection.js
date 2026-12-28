// This file replaces the single-device import/restore panel in connected builds.
// While signed out only the connection form is reachable.
const mainView=document.querySelector('main')
const header=document.querySelector('header')
const gate=document.createElement('section')
gate.id='connection'
document.body.insertBefore(gate,mainView)
let generation=0,checkingVersion=false,connecting=false
let currentBalances=null
let checkedAt=0
function signedOut(message='',origin=GoldNative.endpoint){
  mainView.hidden=header.hidden=true
  mainView.inert=true
  gate.hidden=false
  gate.innerHTML='<div class="bar"><h1>黄金账户</h1><strong>联网版</strong></div>'+
    '<h2>连接企业账本</h2><p class="sub">账本和凭证仅保存在服务端。记账时需要保持网络连接。</p>'+
    '<form id="signIn" autocomplete="off">'+
    (GoldNative.configurable?field('origin','服务域名','text','required inputmode="url" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="ledger.example.com" value="'+esc(origin)+'"'):
      '<p class="endpoint">'+esc(origin)+'</p>')+
    field('username','用户名','text','required maxlength="48" autocomplete="off" autocapitalize="none" spellcheck="false"')+
    field('password','密码','password','required maxlength="256" autocomplete="off"')+
    '<output id="connectionState" role="status"></output><button class="primary action">登录</button></form>'+
    (GoldNative.configurable?'<button type="button" id="retryConnection" hidden class="action">用已保存的登录重试</button>':'')+
    '<button id="cancelConnection" hidden class="plain action">取消连接</button>'+
    '<p class="note">'+(GoldNative.configurable?'请核对企业自建或托管服务的域名。登录后将尝试在此设备自动连接。':'浏览器仅在当前页面保持登录，刷新后需重新登录。')+'</p>'
  $('connectionState').textContent=message
  $('signIn').onsubmit=e=>{e.preventDefault();connectAccount(false)}
  if($('origin'))$('origin').oninput=()=>{
    if(!$('password').value)return
    $('password').value=''
    $('connectionState').textContent='账本地址已改变，请核对地址并重新输入密码。'
  }
  $('cancelConnection').onclick=cancelConnection
  if($('retryConnection'))$('retryConnection').onclick=()=>connectAccount(true)
}
function busyConnection(busy,message){
  connecting=busy
  if($('retryConnection'))$('retryConnection').hidden=true
  $('connectionState').textContent=message
  for(const input of $('signIn').elements)input.disabled=busy
  $('cancelConnection').hidden=!busy
}
function cancelConnection(){
  if(!connecting)return false
  generation++
  busyConnection(false,'已取消连接。')
  return true
}
async function connectAccount(restore){
  if(connecting||online)return
  const attempt=++generation
  busyConnection(true,restore?'正在恢复登录…':'正在连接…')
  let client
  try{
    if(restore){
      client=await GoldNative.recall()
      if(attempt!==generation)return
      if(!client)return busyConnection(false,'')
      $('origin').value=client.origin
    }else{
      const service=GoldNative.serviceAt($('origin')?.value)
      client=await service.login(val('username'),$('password').value)
    }
    if(attempt!==generation)return
    const snap=await readOnline(client)
    if(attempt!==generation)return
    $('cancelConnection').hidden=true
    let temporary=false
    if(!restore&&GoldNative.configurable){
      try{await GoldNative.remember(client)}catch{temporary=true}
    }
    if(attempt!==generation)return
    connecting=false
    activateLedger(client,snap)
    if(temporary)toast('系统凭据存储不可用，本次仅临时登录。')
  }catch(e){
    if(attempt!==generation)return
    const message=e.status||e.name==='Error'?e.message:'连接失败，请检查域名、网络和服务状态。'
    busyConnection(false,message)
    if(restore&&client&&e.status!==401)$('retryConnection').hidden=false
    if(restore&&e.status===401)GoldNative.remember(null).catch(()=>{})
  }finally{
    if(client&&!restore&&client!==online)client.logout().catch(()=>{})
  }
}
function activateLedger(client,snap){
  client.onExpired?.(()=>expireSession(client))
  online=client;local=true
  checkedAt=Date.now()
  operatorName=snap.username
  currentBalances=snap.balances
  overview=snap.before?{summary:snap,page:snap}:null
  data=overview?[]:snap.rows;revision=snap.revision;opening=snap.opening;directory=snap.directory;acc=directory.names
  selection=[];nameQuery='';staged=[];homeScroll=0;date=today()
  gate.hidden=true;gate.textContent=''
  mainView.hidden=header.hidden=mainView.inert=false
  $('notice').className='notice nativeOK'
  reset();render()
  dlg.close();dlg.textContent=''
  window.scrollTo(0,0)
}
function clearSession(client,message){
  if(client!==online)return
  generation++
  cancelHistory()
  client.dispose?.()
  overview=online=currentBalances=deviceQuote=entry=editDraft=oldView=null
  for(const row of data)for(const file of attachments(row))if(file.url)URL.revokeObjectURL(file.url)
  data=[];acc=[];opening=[];directory={};revision=0;local=false;operatorName=''
  for(const file of staged)if(file.url)URL.revokeObjectURL(file.url)
  staged=[];selection=[];nameQuery='';account=-1;filterDraft=[];remindEvidence=false
  pickKeys.clear()
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close()
  picker.textContent=dlg.textContent=''
  for(const id of ['top','rows','notice','filters','pendingTask','toast','count','listname','announcement','footnote','hint'])$(id).textContent=''
  $('q').value=''
  signedOut(message,client.origin)
}
function expireSession(client){
  if(client!==online)return
  clearSession(client,'登录已失效，请重新登录。若刚才有未确认的操作，请先核对原单。')
  if(GoldNative.configurable)GoldNative.remember(null).catch(()=>{})
}
function onlinePanel(){
  pop('企业账本','<div class="summary" id="accountPanel">'+kv('服务地址',online.origin)+kv('当前账号',operatorName)+
    kv('服务端版本',revision)+kv('业务流水',data.length+' 笔')+
    '<p class="note">保存以服务端确认为准。退出将清除当前会话，更换服务请先退出。</p></div>'+
    btn('刷新账本','refreshOnline()','action primary')+
    btn('导出流水 · Excel / CSV','exportJournal(null,false,true)','action')+
    (!data.length&&vendorIds().length?btn('设置期初','startBalance()','action'):'')+
    btn('退出登录','leaveOnline()','action warn'),btn('完成','dlg.close()','primary grow'))
}
async function changeSession(refresh){
  if(!online||switching||writing||exporting||nativeMenuOpen||dlg.open&&!$('accountPanel'))return
  cancelHistory()
  switching=true
  const client=online
  mainView.inert=header.inert=dlg.inert=true
  try{
    if(refresh){
      if(client.pending){
        const saved=await client.pendingResult()
        if(!saved)return fail('上一笔仍未确认，请稍后再核对。')
        const snap=await readOnline(client)
        if(client!==online||snap.revision<saved.revision)return
        client.acknowledge(saved)
        activateLedger(client,snap)
        toast('上一笔已保存。'+(saved.row?.id?'单号 '+saved.row.id:''))
        return
      }
      const snap=await readOnline(client)
      if(client!==online||snap.revision<revision)return
      activateLedger(client,snap)
      toast('已刷新至版本 '+revision)
    }else{
      let message='已退出登录。'
      const [revoked,cleared]=await Promise.allSettled([client.logout(),GoldNative.remember(null)])
      if(revoked.status==='rejected'&&cleared.status==='rejected')return fail('无法清除登录，请恢复网络后重试。')
      if(revoked.status==='rejected')message='本设备已退出，无法确认服务端撤销，请联系管理员停用会话。'
      clearSession(client,message)
    }
  }catch(e){
    if(e.status===401)return expireSession(client)
    if(client===online)fail(client.pending?'上一笔仍待核对，请稍后再刷新，勿重复记账。':'刷新失败，仍显示原版本。请检查网络或账户状态。')
  }finally{
    switching=false
    mainView.inert=!online
    header.inert=dlg.inert=false
  }
}
function refreshOnline(){return changeSession(true)}
function leaveOnline(){return changeSession(false)}

async function checkOnline(){
  if(!online||document.hidden||writing||switching||exporting||checkingVersion||loadingHistory)return
  const client=online,base=revision
  checkingVersion=true
  let message
  try{
    const confirmed=await client.pendingResult?.()
    if(confirmed&&client===online&&base===revision&&!writing&&dlg.open&&$('err'))
      $('err').textContent='上一笔已入账。请关闭表单并刷新核对，勿重复记账。'
    const latest=await client.head()
    checkedAt=Date.now()
    message=confirmed?' · 上一笔已入账，请刷新核对，勿重复记账。':
      latest.revision!==base?' · 有新版本，请刷新':''
    if(!confirmed&&latest.revision>base&&client===online&&revision===base&&!dlg.open&&!picker.open&&!writing&&!switching&&!loadingHistory&&
      (!overview||overview.page===overview.summary)){
      const snap=await readOnline(client)
      if(client!==online||revision!==base||snap.revision<latest.revision||dlg.open||picker.open||writing||switching||loadingHistory)return
      if(overview||!snap.before){
        const scroll=window.scrollY
        overview=snap.before?{summary:snap,page:snap}:null
        currentBalances=snap.balances;revision=snap.revision;data=overview?[]:snap.rows
        directory=snap.directory;acc=directory.names;opening=snap.opening
        if(!activeVendor(account))account=-1
        render()
        window.scrollTo(0,scroll)
        message=' · 已同步'
      }
    }
  }
  catch(e){
    if(e.status===401)return expireSession(client)
    message=client.pending?' · 上一笔结果待确认，请先核对。':
      ' · 连接中断，上次核对 '+new Date(checkedAt).toLocaleTimeString()
  }
  finally{checkingVersion=false}
  if(client===online&&base===revision&&!loadingHistory&&!switching&&$('remoteState'))$('remoteState').textContent=message
}
document.addEventListener('visibilitychange',checkOnline)
window.addEventListener('online',checkOnline)
window.addEventListener('offline',()=>{if($('remoteState'))$('remoteState').textContent=' · 已断网，无法保存'})
setInterval(checkOnline,1500)
function startConnection(){
  signedOut()
  if(GoldNative.configurable)connectAccount(true)
}

async function postCommand(rows,balances,dir){
  const client=online
  if(!client)return
  const row=rows[0]
  const command=row?await GoldNative.commandFor(row,data[row.i],encoded,entry?.manual):
    dir===directory?{action:'opening',opening:balances}:{action:'directory',directory:dir,opening:balances}
  if(command.directory)command.directory={...command.directory,log:[]}
  if(client!==online)throw Error('登录已切换。')
  const result=await client.submit(revision,command)
  if(client!==online)throw Error('登录已切换。')
  if(row){
    valid(result.row?.i===row.i)
    for(const file of attachments(row))if(file.url)URL.revokeObjectURL(file.url)
    Object.assign(row,result.row)
  }else{
    directory=result.directory;acc=directory.names;opening=result.opening
  }
  revision=result.revision
  currentBalances=result.balances
}

// A partial page never becomes the array used by reports, edits or exports.
let overview=null,loadingHistory=null
async function readOnline(client){
  if(!client.summary)return readBook(client)
  const snap=await client.summary()
  return readBook({read:async()=>snap},snap.before||0)
}
function renderOverview(){
  const {summary,page}=overview
  header.hidden=true
  $('history').hidden=$('bookBar').hidden=true
  $('footnote').textContent='结存来自全账。近期流水按登记顺序排列，完整账本可按业务日期筛选和导出。'
  const sum=currentBalances.reduce((n,x)=>n+x,0)
  const buttons=btn('打开完整账本','openHistory()','action primary')+
    '<div class="grid">'+btn('记一笔','openHistory(create)','action')+
    btn('进销存汇总','openHistory(stockReport)','action')+'</div>'
  const cards=acc.map((name,i)=>isStock(i)?kv(name+(activeVendor(i)?'':'（已停用）'),grams(currentBalances[i])+' 克'):'').join('')
  const value=grams(sum)
  $('top').innerHTML='<section class="hero"><div class="bar mainlabel">全账净结存'+
    '<button aria-label="'+(masked?'显示数字':'隐藏数字')+'" class="showeye" onclick="masked=!masked;renderOverview()">'+icon(masked?'blind':'eye')+'</button>'+
    '</div><div class="big '+(value.length>12?'huge':value.length>9?'long':'')+'">'+value+'<i>克</i></div>共 '+summary.entries+' 笔流水</section>'+
    buttons+'<details class="panel remote-cards"><summary>存料卡结存</summary>'+cards+'</details>'+
    '<section class="panel recent"><div class="bar phead"><h2>近期登记</h2><small>第 '+(page.before+1)+' 至 '+
    (page.before+page.rows.length)+' 笔</small></div>'+
    page.rows.slice().reverse().map(row=>'<button class="entry '+(row.voided?'bad':'')+
      '" onclick="openHistory(()=>detail('+row.i+'))"><span>'+esc(row.d)+'</span><span><b>'+subject(row)+
      '</b><small>'+esc(row.id)+'</small></span><span class="num">'+grams(row.w)+' 克</span>'+
      '<span class="tag">'+(row.voided?'已作废 · ':'')+esc(kinds[row.t])+'</span></button>').join('')+
    '<div class="bar phead">'+(page.before<summary.before?btn('较新一页','browseHistory(1)'):'<span></span>')+
    (page.before?btn('较早一页','browseHistory(-1)'):'')+'</div></section>'
}
function cancelHistory(){
  if(!loadingHistory)return false
  loadingHistory=null
  $('top').inert=false
  $('remoteState').textContent=' · 已取消加载'
  return true
}
async function loadHistory(fetchPage,apply){
  if(!online||!overview||loadingHistory||switching)return
  const task=loadingHistory={},start=overview,client=online
  const current=()=>task===loadingHistory&&start===overview&&client===online
  const progress=loaded=>{
    if(!current())throw Error('已取消')
    $('remoteState').innerHTML=' · 正在加载 '+loaded+' / '+start.summary.entries+' '+btn('取消','cancelHistory()')
  }
  $('top').inert=true
  progress(0)
  try{
    const result=await fetchPage(client,start,progress)
    if(!current())return
    $('remoteState').textContent=''
    apply(result)
  }catch(e){
    if(current())$('remoteState').textContent=e.status===409?' · 账本已更新，请刷新后再查看。':
      e.status===401?' · 登录已失效，请重新登录。':' · 加载失败，已保留当前页面。'
  }finally{
    if(loadingHistory===task){loadingHistory=null;$('top').inert=false}
  }
}
function browseHistory(direction){
  return loadHistory(async(client,{summary,page})=>{
    const end=direction<0?page.before:Math.min(summary.entries,page.before+page.rows.length+50)
    const next=await client.older(summary,end,50)
    return readBook({read:async()=>({...summary,...next})},next.before)
  },page=>{
    overview.page=page
    renderOverview()
    $('top').querySelector('h2').scrollIntoView({block:'start'})
  })
}
function openHistory(after){
  return loadHistory((client,{summary},progress)=>readBook({read:()=>client.complete(summary,progress)}),
    snap=>{activateLedger(online,snap);after?.()})
}
