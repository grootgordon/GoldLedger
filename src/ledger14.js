// Native persistence. The demo stays in memory and is never written to the book.
const today=()=>now().slice(0,10)
const attachments=r=>[...r.files,...r.pays.flatMap(p=>p.files)]
const copyRow=i=>copyStored(data[i])
async function loadImages(){
  const list=dlg.querySelectorAll('img[data-pic]')
  for(const img of list){
    if(!img.isConnected||!dlg.open)return
    const [i,j,k]=img.dataset.pic.split(',').map(Number)
    const f=(j===-1?data[i].files:data[i].pays[j].files)[k]
    try{ const store=await activeStore();const bytes=await store.getImage(f)
      if(img.isConnected&&dlg.open)img.src=bytes
    }catch{img.alt='图片读取失败'}
  }
}
// A verified backup is a point-in-time event, never a promise of ongoing sync.
let verifiedBackup
if(!serverOnly)try{verifiedBackup=JSON.parse(localStorage.getItem('verified-backup'))}catch{}
function rememberBackup(kind){
  verifiedBackup={kind,time:now(),revision}
  try{localStorage.setItem('verified-backup',JSON.stringify(verifiedBackup))}catch{}
  backupNotice()
}
function forgetBackup(){
  verifiedBackup=null
  try{localStorage.removeItem('verified-backup')}catch{}
}
function backupNotice(){
  if(!local){
    if($('notice').querySelector('[data-retry]'))return
    $('notice').textContent='示例账本 · 刷新后重置，不保存到本机'
    return
  }
  if(online){
    $('notice').innerHTML='企业账本 · '+esc(new URL(online.origin).host)+' · '+esc(operatorName)+' · 版本 '+revision+
      '<span id="remoteState"></span>'+btn('刷新','refreshOnline()')+btn('退出','leaveOnline()')
    return
  }
  const last=verifiedBackup
  const state=last&&last.revision<=revision?
    '上次核验'+esc(last.kind)+' '+esc(last.time)+(last.revision===revision?'':' · 此后有改动'):
    (GoldNative.desktop?'仅存此电脑':GoldNative.browser?'仅存此浏览器':'仅存本机')+(revision?'':'，请定期异地备份')
  $('notice').innerHTML='离线账本 · '+state+(revision?btn('去备份','manage()'):'')
}
async function readBook(source,offset=0){
  const store=source||await activeStore(),snap=await store.read()
  const directory=readDirectory(snap?.directory?.names||[],snap?.directory)
  const opening=snap?.opening||directory.names.map(()=>0)
  valid(opening.length===directory.names.length&&opening.every(Number.isSafeInteger))
  valid(opening.every((n,i)=>directory.names[i]!==null||n===0))
  const rows=snap?.rows||[]
  valid(rows.every((r,i)=>r.i===i+offset&&[r.a,r.b].every(n=>Number.isInteger(n)&&n>=0&&!!directory.names[n])))
  valid(rows.every(r=>typeof r.id==='string'&&/^[A-Za-z0-9-]+$/.test(r.id)&&/^\d{4}-\d{2}-\d{2}$/.test(r.d)&&
    Number.isSafeInteger(r.w)&&r.w>0&&[0,1,2,3,4,5,6].includes(r.t)&&Array.isArray(r.logs)&&
    attachments(r).every(f=>!('url' in f||'blob' in f))))
  unifyDirectory(directory,opening)
  if(serverOnly){
    valid(typeof snap?.username==='string'&&Number.isSafeInteger(snap.revision)&&snap.revision>=0)
    valid(Array.isArray(snap.balances)&&snap.balances.length===opening.length&&snap.balances.every(Number.isSafeInteger))
    return {...snap,directory}
  }
  return {rows,opening,directory,revision:snap?.revision||0}
}
async function switchBook(useLocal){
  if(serverOnly||switching||writing||local===useLocal||(!useLocal&&!demoEnabled))return
  switching=true
  document.querySelector('main').inert=true
  $('notice').textContent=''
  try{
    const snap=useLocal?await readBook():null
    const rows=useLocal?snap.rows:demo
    if(local)for(const r of data)for(const f of attachments(r))if(f.url)URL.revokeObjectURL(f.url)
    directory=snap?.directory||demoDirectory;acc=directory.names
    selection=[];nameQuery='';staged=[];homeScroll=0
    local=useLocal;data=rows;revision=snap?.revision||0;opening=snap?.opening||zero()
    date=local?today():'2026-12-24'
    $('notice').className='notice'+(local?' nativeOK':'')
    reset();render()
  }catch{
    $('notice').className='notice'
    $('notice').innerHTML='本机账本未打开。当前仅可试用示例，请勿录入真实资料。<button data-retry onclick="switchBook(true)">重试</button>'
  }finally{document.querySelector('main').inert=false;switching=false}
}
// Check the revision and commit both metadata and record changes in one transaction.
function fail(message){
  if(!dlg.open)return toast(message)
  let el=$('err')
  if(!el){el=document.createElement('div');el.className='error';el.id='err';dlg.querySelector('.inside').prepend(el)}
  el.textContent=message
  el.scrollIntoView({block:'center'})
}
async function persist(rows,balances,dir=directory){
  if(writing||!local)return false
  writing=true;dlg.inert=true
  try{
    if(serverOnly){await postCommand(rows,balances,dir);return true}
    const store=await activeStore()
    await store.write(rows,balances,dir,revision,encoded)
    revision++;opening=balances;directory=dir;acc=dir.names
    return true
  }catch(error){
    if(['image read','image format'].includes(error?.message)){
      fail('凭证未保存。请移除本次选择的图片，重新从本机选择 JPG、PNG 或 WebP 原图，再试一次。')
      return false
    }
    if(serverOnly&&!online)return false
    if(online){
      if(error.status===401){expireSession(online);return false}
      if(error.unconfirmed){fail('上一笔结果待确认，请先核对，切勿重录。');return false}
      if(error.status===410||error.status===403||error.cancelled){fail(error.message);return false}
      fail(error.message==='conflict'?'其他设备已更新，未覆盖。请记下输入，关闭表单后点「刷新」再核对。':
        [401,413,422,429].includes(error.status)?error.message:
        '未能确认联网保存结果。请保留输入，联网后先刷新核对，避免重复记账。')
      return false
    }
    fail(error?.message==='size'?'没有保存。浏览器账本已达便携备份上限，请减少图片并导出备份。':error?.message==='conflict'?'没有保存。账本已更新，请先记下当前输入并重启应用。':'本机写入失败，未保存。请检查手机剩余空间，备份后再试。')
    return false
  }finally{writing=false;dlg.inert=false}
}
dlg.addEventListener('cancel',e=>{if(writing||exporting)e.preventDefault()})
async function commit(r){
  if(local&&!await persist([r],opening))return false
  data[r.i]=r
  return true
}
function settings(){
  const option=(id,title,description,checked,change)=>
    '<div class="block"><label class="setting-row"><span class="grow"><strong>'+title+'</strong><span class="sub" id="'+id+'Help">'+description+'</span></span>'+
    '<input type="checkbox" switch role="switch" id="'+id+'" '+(checked?'checked':'')+' onchange="'+change+'(this.checked)" aria-label="'+title+'" aria-describedby="'+id+'Help"></label></div>'
  pop('设置','<div class="summary"><h3>黄金账户 · '+(online?'联网研发版':'单机试用版 0.5.5')+'</h3><p class="sub">'+(online?esc(operatorName)+' · '+esc(online.origin):'本机记账')+' · 请使用模拟资料</p></div>'+
    option('evidenceSetting','提醒补凭证','标出待补打款、收款或转存凭证的单据。关闭后仍能在流水中筛选。',remindEvidence,'toggleReminders')+
    (online?'':option('demoSetting','显示示例账本','仅演示操作，不写入真实账本。',demoEnabled,'toggleDemo'))+
    '<div class="block">'+(local?btn(online?'账号与服务器':'本机账本管理','manage()','action'):'')+btn('使用说明','guide()','action')+'</div>',btn('完成','dlg.close()','primary grow'))
}
async function toggleDemo(enabled){
  if(serverOnly||writing||switching)return
  if(!enabled&&!local){await switchBook(true);if(!local){$('demoSetting').checked=true;return}}
  demoEnabled=enabled;try{localStorage.setItem('gold-demo-visible',enabled?'1':'0')}catch{}
  render();toast(enabled?'已显示示例账本':'已隐藏示例账本')
}
function manage(){
  if(!local)return
  const n=data.reduce((total,r)=>total+totalFiles(r),0)
  if(online)return onlinePanel(n)
  pop('本机账本管理',
    '<div class="summary"><h3>本机账本 · '+data.length+' 笔流水 · '+n+' 张图片</h3><p class="note">'+(GoldNative.desktop?'此电脑独立保存一份账本。':GoldNative.browser?'此浏览器共用一份账本，清除网站数据会丢失账本。请勿使用公共设备。':'本机 SQLite · 无多人同步。')+'本机数据和导出文件未单独加密。</p></div>'+
    btn('导出流水 · Excel / CSV','exportJournal(null,false,true)','action')+
    transferPanel()+
    (unusedExamples().length?btn('清理未使用的示例存料卡','confirmCleanExamples()','action'):'')+
    '<div class="block"><h3>期初结存</h3>'+acc.map((a,i)=>isStock(i)?kv(a+(activeVendor(i)?'':'（已停用）'),grams(opening[i])+' 克'):'').join('')+
    (data.length?'<p class="note">已有流水，期初已锁定。错单可从详情中注明原因后作废，再按正确数据重记。</p>':!vendorIds().length?'<p class="note">请先新增存料卡。</p>':btn('设置期初','startBalance()','action'))+'</div>'+
    (GoldNative.android?'<div class="block"><h3>Android 完整备份与恢复</h3><p>完整备份包含 SQLite 账本、原始图片、作废记录及校验清单。备份文件未加密，请保存到安全位置。</p>'+
    btn('备份账本','backupFile()','action primary')+
    btn('恢复账本','loadBackup()','action')+
    '<div class="error" id="err" role="alert"></div><div id="bstate" class="note" role="status"></div></div>':'')+
    '<div class="notice">卸载或清除应用数据会丢失本机账本。请定期导出并核实备份，不要将这里作为唯一账本。建议只记账号尾号，图片先遮挡无关敏感信息。</div>',btn('返回账本','dlg.close()','primary grow'))
}
function startBalance(){
  if(!local||data.length||!vendorIds().length)return
  formOpen('设置期初结存','<div class="summary full">填写开始记账前各家的结存。存料填正数，欠料填负数，单位为克。期初不计采购，记第一笔后锁定。</div>'+
    vendorIds().map(i=>field('op'+i,displayName(i),'number','step=".001" min="-99999999" max="99999999" required value="'+opening[i]/1000+'"')).join(''),
    async()=>{const balances=opening.map((n,i)=>activeVendor(i)?Math.round(num('op'+i)*1000):n)
      if(await persist([],balances)){reset();render();dlg.close();toast(online?'期初已保存到联网账本':'期初已保存到本机')}},'dlg.close()','保存期初')
}
function voidForm(i){
  if(!local||data[i].voided)return
  const r=copyRow(i)
  formOpen('作废单据','<div class="notice full">'+r.id+' · '+subject(r)+' · '+g(r.w)+' 克<br>作废后将重算结存和待收待付，汇总也会扣除本单已登记的收付款。原单、收付款记录和图片将保留。此操作不可撤销，不发生任何实际退款。</div><label class="full">作废原因<textarea id="why" maxlength="100" required></textarea></label>',async()=>{
    if(!local)return
    if(!val('why'))return fail('请填写原因。')
    r.voided=val('why');r.logs.unshift([operatorName,now(),'作废单据 · '+r.voided])
    if(await commit(r)){render();detail(i,'单据已作废，结存已重算。')}
  },'detail('+i+')','确认作废')
}
const encoded=blob=>new Promise((ok,no)=>{
  const reader=new FileReader()
  const failed=()=>no(Error('image read'))
  reader.onload=()=>ok(reader.result)
  reader.onerror=reader.onabort=failed
  try{reader.readAsDataURL(blob)}catch{failed()}
})
let exporting=false,pendingRestore=false
dlg.addEventListener('close',()=>{if(pendingRestore&&!writing){pendingRestore=false;GoldNative.discardBackup().catch(()=>{})}})
async function backupFile(){
  if(serverOnly||!local||writing||exporting)return
  exporting=true;dlg.inert=true
  const status=$('bstate')
  try{
    status.textContent='正在整理 SQLite 快照与原图，请稍候…'
    const result=await GoldNative.saveBackup()
    if(result.verified)rememberBackup('完整备份')
    status.textContent=result.cancelled?'已取消备份。':result.verified?'备份已保存并通过读回校验。':'备份未确认完成。'
  }catch(e){status.textContent='备份未完成：'+(e?.message||'请检查剩余空间。')}
  finally{exporting=false;dlg.inert=false}
}
function valid(v){if(!v)throw new Error('invalid')}
function integer(v,max=99999999000){return Number.isSafeInteger(v)&&Math.abs(v)<=max}
async function cancelRestore(){
  pendingRestore=false;await GoldNative.discardBackup().catch(()=>{});manage()
}
async function loadBackup(){
  if(serverOnly||!local||writing||exporting)return
  exporting=true;dlg.inert=true
  const status=$('bstate')
  let pack
  try{
    status.textContent='请选择 .goldbackup 文件…'
    pack=await GoldNative.pickBackup()
    if(pack.cancelled){status.textContent='已取消恢复。';return}
    status.textContent='文件已通过完整性与原图校验。'
  }catch(e){status.textContent='未恢复，原账本未改动：'+(e?.message||'文件校验失败。');return}
  finally{exporting=false;dlg.inert=false}
  if(!dlg.open){await GoldNative.discardBackup().catch(()=>{});return}
  pendingRestore=true
  formOpen('确认恢复账本','<div class="summary full"><h3>备份预览</h3>'+kv('备份时间',pack.created)+kv('存料卡',pack.accounts+' 张')+kv('流水',pack.rows+' 笔')+kv(pack.parties==null?'旧客户':'往来方',(pack.parties??pack.customers??0)+' 个')+kv('收付款记录',pack.payments+' 笔')+kv('原始图片',pack.images+' 张')+kv('作废记录',pack.voided+' 笔')+kv('全账净结存',g(pack.netMg)+' 克')+'</div><div class="notice full">恢复后将整体替换当前账本，不会合并。系统会保留替换前的本机快照，失败自动回退。建议提前把当前账本另行备份。</div><label class="notice accept full"><input type="checkbox" required><span>我确认用此备份替换当前本机账本。</span></label>',async()=>{
    if(serverOnly||!local||writing||exporting)return
    writing=true;dlg.inert=true
    try{
      const snap=await GoldNative.restoreBackup(readBook)
      forgetBackup()
      data=snap.rows;directory=snap.directory;acc=directory.names;opening=snap.opening;revision=snap.revision
      date=today();selection=[];nameQuery='';reset();render();pendingRestore=false;dlg.close();toast('恢复成功，原账本快照已保留')
    }catch(e){fail(e?.message||'恢复失败，请勿卸载。')}
    finally{writing=false;dlg.inert=false}
  },'cancelRestore()','确认替换并恢复')
}
// Upgrade a detached snapshot. The first successful write persists the directory and
// the extra zero openings together. Neither sales nor original stock IDs are rewritten.
function unifyDirectory(dir,initial){
  if(dir.profiles){delete dir.customers;return}
  dir.profiles=dir.names.map(name=>name?{type:'未分类',stock:true}:null)
  const taken=new Set(dir.names.filter(Boolean).map(normalized))
  dir.legacyBuyers=(dir.customers||[]).map(c=>{
    let name=c.name,n=1
    while(taken.has(normalized(name))){
      const suffix='（原客户'+(n===1?'':n)+'）'
      name=Array.from(c.name).slice(0,48-suffix.length).join('')
      while(name.length+suffix.length>48)name=Array.from(name).slice(0,-1).join('')
      name+=suffix;n++
    }
    taken.add(normalized(name))
    const i=dir.names.push(name)-1
    dir.profiles.push({type:'未分类',stock:false})
    dir.links.push([]);initial.push(0)
    if(c.archived)dir.archived.push(i)
    return i
  })
  delete dir.customers
}
function readDirectory(names,dir){
  valid(Array.isArray(names))
  const existing=names.filter(n=>n!==null)
  valid(existing.every(n=>typeof n==='string'&&n.trim()&&n.length<=48)&&new Set(existing).size===existing.length)
  if(!dir){valid(!names.length);return {names:[],labels:[],links:[],log:[],archived:[],customers:[]}}
  const archived=dir.archived===undefined?[]:dir.archived
  valid(Array.isArray(archived)&&new Set(archived).size===archived.length&&archived.every(i=>Number.isInteger(i)&&!!names[i]))
  valid(JSON.stringify(names)===JSON.stringify(dir.names))
  valid(Array.isArray(dir.labels)&&dir.labels.every(t=>t===null||(typeof t==='string'&&t.trim()&&t.length<=32)))
  const active=dir.labels.filter(Boolean)
  valid(new Set(active).size===active.length)
  valid(Array.isArray(dir.links)&&dir.links.length===names.length&&dir.links.every(list=>Array.isArray(list)&&new Set(list).size===list.length&&list.every(k=>Number.isInteger(k)&&!!dir.labels[k])))
  valid(Array.isArray(dir.log)&&dir.log.every(v=>typeof v==='string'))
  valid(dir.links.every((list,i)=>names[i]!==null||!list.length))
  return {names:names.slice(),labels:dir.labels,links:dir.links,log:dir.log,archived,customers:dir.customers||[],profiles:dir.profiles,legacyBuyers:dir.legacyBuyers,cardOrder:dir.cardOrder}
}
$('lens').innerHTML=icon('search')
$('q').oninput=list
window.handleLedgerBack=()=>{
  if(serverOnly&&!online)return cancelConnection()
  if(serverOnly&&cancelHistory())return true
  if(writing||switching||exporting||nativeMenuOpen)return true
  if($('proofReview')?.open){$('proofCancel').click();return true}
  if($('discardEntry').open){$('discardEntry').close();return true}
  if(picker.open){closeSupplier();return true}
  if(dlg.open&&dlg.classList.contains('booking-screen')){if(!closePad())cancelEntry();return true}
  if(dlg.open){dlg.close();return true}
  if(account>=0){showAccount(-1);return true}
  return false
}
if(serverOnly)startConnection()
else{render();switchBook(true);fetchSettings()}

let lastDay=today()
function checkBusinessDay(){
  if(document.hidden||dlg.open||writing||switching||exporting)return
  const day=today()
  if(lastDay===day)return
  if(local){
    if(oldView?.date===lastDay)oldView.date=day
    if(date===lastDay)date=day
    render()
  }
  lastDay=day
  fetchSettings()
}
document.addEventListener('visibilitychange',checkBusinessDay)
dlg.addEventListener('close',checkBusinessDay)
setInterval(checkBusinessDay,60000)
