// This file replaces the single-device import/restore panel in connected builds.
// While signed out only the connection form is reachable.
const mainView=document.querySelector('main')
const header=document.querySelector('header')
const gate=document.createElement('section')
gate.id='connection'
document.body.insertBefore(gate,mainView)
let generation=0,checkingVersion=false,connecting=false
let currentBalances=null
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
    const snap=await readBook(client)
    if(attempt!==generation)return
    connecting=false
    $('cancelConnection').hidden=true
    let temporary=false
    if(!restore&&GoldNative.configurable){
      try{await GoldNative.remember(client)}catch{temporary=true}
    }
    activateLedger(client,snap)
    if(temporary)toast('系统凭据存储不可用，本次仅临时登录。')
  }catch(e){
    if(attempt!==generation)return
    const message=e.status||e.name==='Error'?e.message:'连接失败，请检查域名、网络和服务状态。'
    busyConnection(false,message)
    if(restore&&client&&e.status!==401)$('retryConnection').hidden=false
  }finally{
    if(client&&!restore&&client!==online)client.logout().catch(()=>{})
  }
}
function activateLedger(client,snap){
  online=client;local=true
  operatorName=snap.username
  currentBalances=snap.balances
  data=snap.rows;revision=snap.revision;opening=snap.opening;directory=snap.directory;acc=directory.names
  selection=[];nameQuery='';staged=[];homeScroll=0;date=today()
  gate.hidden=true;gate.replaceChildren()
  mainView.hidden=header.hidden=mainView.inert=false
  $('notice').className='notice nativeOK'
  reset();render()
  dlg.close();dlg.replaceChildren()
  window.scrollTo(0,0)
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
  switching=true
  mainView.inert=header.inert=dlg.inert=true
  try{
    if(refresh){
      activateLedger(online,await readBook(online))
      toast('已刷新至版本 '+revision)
    }else{
      const client=online
      let message='已退出登录。'
      const [revoked,cleared]=await Promise.allSettled([client.logout(),GoldNative.remember(null)])
      if(revoked.status==='rejected'&&cleared.status==='rejected')return fail('无法清除登录，请恢复网络后重试。')
      if(revoked.status==='rejected')message='本设备已退出，无法确认服务端撤销，请联系管理员停用会话。'
      generation++
      online=currentBalances=deviceQuote=entry=editDraft=oldView=null
      data=[];acc=[];opening=[];directory={};revision=0;local=false;operatorName=''
      for(const file of staged)if(file.url)URL.revokeObjectURL(file.url)
      staged=[];selection=[];nameQuery='';account=-1;filterDraft=[];remindEvidence=false
      pickKeys.clear();picker.replaceChildren()
      dlg.close();dlg.replaceChildren()
      for(const id of ['top','rows','notice','filters','pendingTask','toast','count','listname'])$(id).replaceChildren()
      $('q').value=''
      signedOut(message,client.origin)
    }
  }catch(e){
    fail(e.status===401?e.message:'刷新失败，仍显示原版本。请检查网络或账户状态。')
  }finally{
    switching=false
    mainView.inert=!online
    header.inert=dlg.inert=false
  }
}
function refreshOnline(){return changeSession(true)}
function leaveOnline(){return changeSession(false)}

async function checkOnline(){
  if(!online||document.hidden||writing||switching||exporting||checkingVersion)return
  const client=online,base=revision
  checkingVersion=true
  let message
  try{message=(await client.head()).revision!==base?' · 有新版本，请刷新':''}
  catch(e){message=e.status===401?' · 登录失效，请重新登录':' · 连接异常，无法确认保存'}
  finally{checkingVersion=false}
  if(client===online&&base===revision&&$('remoteState'))$('remoteState').textContent=message
}
document.addEventListener('visibilitychange',checkOnline)
window.addEventListener('online',checkOnline)
window.addEventListener('offline',()=>{if($('remoteState'))$('remoteState').textContent=' · 已断网，无法保存'})
setInterval(checkOnline,20000)
function startConnection(){
  signedOut()
  if(GoldNative.configurable)connectAccount(true)
}

async function postCommand(rows,balances,dir){
  const row=rows[0]
  const command=row?await GoldNative.commandFor(row,data[row.i],encoded,entry?.manual):
    dir===directory?{action:'opening',opening:balances}:{action:'directory',directory:dir,opening:balances}
  const result=await online.submit(revision,command)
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
