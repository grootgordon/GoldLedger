// A label ID refers to an append-only slot. Removing a label leaves the other IDs intact.
// IDs are journal references. Deleted slots are never renumbered or reused.
const isStock=i=>!!acc[i]&&(directory.profiles?.[i]?.stock??true)
const isParty=i=>!!acc[i]&&directory.profiles?.[i]?.type!=='本店'
const activeParty=i=>isParty(i)&&!directory.archived.includes(i)
const activeVendor=i=>isStock(i)&&!directory.archived?.includes(i)
const vendorIds=()=>acc.flatMap((_,i)=>activeVendor(i)?[i]:[])
const hasHistory=i=>opening[i]!==0||data.some(r=>r.a===i||r.b===i||r.t===5&&buyerOf(r)===i)||directory.legacyBuyers?.includes(i)
const tagIds=()=>directory.labels.flatMap((t,i)=>t===null?[]:[i])
const usage=k=>directory.links.filter((set,i)=>activeVendor(i)&&set.includes(k)).length
const labelName=k=>k===-3?'有存料':k===-4?'我方欠料':k===-1?'未打标签':esc(directory.labels[k])
function matched(ids=selection,q=nameQuery,b=balances(date)){
  const term=q.trim().toLowerCase()
  return acc.flatMap((name,i)=>activeVendor(i)&&name.toLowerCase().includes(term)&&ids.every(k=>k===-3?b[i]>0:k===-4?b[i]<0:k===-1?!directory.links[i].length:directory.links[i].includes(k))?[i]:[])
}
function chip(txt,on,act){return '<button class="chip" aria-pressed="'+on+'" onclick="'+act+'">'+txt+'</button>'}
function quickPick(k){selection=k===-2||selection.length===1&&selection[0]===k?[]:[k];nameQuery='';drawCards()}
function drawCards(b=balances(date)){
  const selected=selection.length>0||!!nameQuery
  const quick=tagIds().sort((a,b)=>usage(b)-usage(a)||a-b).slice(0,3)
  const visible=new Set(matched(selection,nameQuery,b)),order=orderedCards(b)
  const ids=order.filter(i=>visible.has(i)),sum=ids.reduce((n,i)=>n+b[i],0)
  const heading='<div class="bar supplierHeading"><div class="row"><h2>存料卡</h2><small>'+ids.length+' 张</small></div><div class="row">'+(vendorIds().length>1||directory.cardOrder?btn('排序','sortCards()','compact sort-cards'):'')+(vendorIds().length||selected?'<button id="addVendor" class="plain" onclick="editLabels(-1)">＋ 新增存料卡</button>':'')+'</div></div>'
  const shortcuts=[-3,-4].filter(k=>matched([k],'',b).length).concat(quick)
  const tools='<div class="bar chipbar"><div class="row scrollchips">'+chip('全部',!selected,'quickPick(-2)')+shortcuts.map(k=>chip(labelName(k),selection.includes(k),'quickPick('+k+')')).join('')+'</div>'+btn(icon('tune')+(window.GoldNative?.choose?' 多条件':' 筛选')+(selected?' ('+(selection.length+(nameQuery?1:0))+')':''),'openFilter()','filterBtn mid')+'</div>'
  const sub=selected?'<div class="bar wrap subtotal"><div class="row wrap grow">'+[...selection.map(labelName),...(nameQuery?['名称含「'+esc(nameQuery)+'」']:[])].map(txt=>'<span class="mini">'+txt+'</span>').join('')+'</div><div class="row wrap"><b>已选 '+ids.length+' 张'+(ids.length?' · 净结存 '+grams(sum)+' 克':'')+'</b>'+btn('清空筛选','quickPick(-2)','plain compact')+'</div></div>':''
  const tiles=ids.map(i=>'<button class="tile" data-card="'+i+'" data-stock="'+(b[i]>0?'yes':b[i]<0?'debt':'zero')+'" onclick="showAccount('+i+')"><span class="bar"><span class="accname">'+displayName(i)+'</span><span class="status '+(b[i]<0?'owes':b[i]?'has':'')+'">'+(b[i]<0?'我方欠料':b[i]?'存料':'结清')+'</span></span><span class="bar tilevalue '+(grams(b[i]).length>10?'wide':grams(b[i]).length>7?'medium':'')+'"><b class="'+(b[i]<0?'neg':'')+'">'+grams(b[i])+' <small>克</small></b>'+icon('next')+'</span>'+(directory.links[i].length?'<small class="tile-notes">'+directory.links[i].map(labelName).join(' · ')+'</small>':'')+'</button>').join('')
  const archived=(directory.archived||[]).filter(isStock)
  const inactive=archived.length?btn('已停用 '+archived.length+' 张 · 结存 '+grams(archived.reduce((v,i)=>v+b[i],0))+' 克 '+icon('next'),'archivedVendors()','action inactive-vendors'):''
  const empty=(archived.length?'':'<p class="first-step">金料存在哪里？本店实物用本店库存卡，委托保管可用往来方的存料卡。</p>')+'<button class="primary" id="addVendor" onclick="editLabels(-1)">'+(archived.length?'＋ 新增存料卡':'＋ 添加第一张存料卡')+'</button>'+(!archived.length?btn('建立本店库存','editLabels(-1,null,&quot;建立本店库存&quot;,true)','action')+btn('直接记第一笔采购','create(0,-1,true)','action'):'')
  const cards=ids.length?'<div class="tiles">'+tiles+'</div>':'<div class="panel none">'+(selected?'没有匹配的存料卡<br>'+btn('显示全部存料卡','quickPick(-2)','plain'):empty)+'</div>'
  $('cardGroup').innerHTML=heading+(selected||vendorIds().length?tools:'')+sub+cards+inactive
  const chips=$('cardGroup').querySelector('.scrollchips')
  if(chips&&(shortcuts.length||selected)){
    const keys=[-2,...shortcuts]
    const current=!selected?0:selection.length===1&&!nameQuery?keys.indexOf(selection[0]):-1
    mountChoice(chips,'快速筛选',[...chips.children].map(el=>el.textContent),current,i=>quickPick(keys[i]))
  }
  if(ids.length>1){
    const tiles=$('cardGroup').querySelector('.tiles')
    tiles.onreorder=(from,to)=>saveCardOrder(reorderCards(order,ids,from,to))
    enableCardDrag(tiles)
  }
}
let filterDraft,editDraft
function openFilter(){
  filterDraft=selection.slice()
  pop('筛选存料卡','<label>存料卡名称<input type="search" autocomplete="off" placeholder="输入名称查找" id="nameSearch" value="'+esc(nameQuery)+'" oninput="drawFilter()"></label><div class="block"><div class="bar"><h3>同时满足以下条件</h3>'+btn('管理标签','manageLabels()','plain compact')+'</div><div id="conditions"></div></div><p class="note">筛选只改变显示的存料卡。全账流水和可选转存对象保持不变。</p>',btn('重置','filterDraft=[];document.getElementById(&quot;nameSearch&quot;).value=&quot;&quot;;drawFilter()')+'<button id="applyTags" class="primary grow" onclick="applyFilter()"></button>')
  drawFilter()
}
function toggleFilter(k){
  if(filterDraft.includes(k))filterDraft=filterDraft.filter(x=>x!==k)
  else{
    if(k<-1)filterDraft=filterDraft.filter(x=>x>=-1)
    else if(k===-1)filterDraft=filterDraft.filter(x=>x<-1)
    else filterDraft=filterDraft.filter(x=>x!==-1)
    filterDraft.push(k)
  }
  drawFilter()
}
function checkRow(txt,on,act,n=''){
  return '<button class="checkrow bar" aria-pressed="'+on+'" onclick="'+act+'"><span class="row grow"><span class="tick">'+(on?'✓':'')+'</span><span class="grow">'+txt+'</span></span><small>'+n+'</small></button>'
}
function drawFilter(){
  $('conditions').innerHTML=(!tagIds().length?'<div class="note">暂无标签。打开存料卡，点「编辑存料卡」即可添加。</div>':'')+[-3,-4,...tagIds(),-1].map(k=>checkRow(labelName(k),filterDraft.includes(k),'toggleFilter('+k+')',matched([k],'').length+' 张')).join('')
  $('applyTags').textContent='查看 '+matched(filterDraft,val('nameSearch')).length+' 张'
}
function applyFilter(){selection=filterDraft.slice();nameQuery=val('nameSearch');dlg.close();drawCards()}
function normalized(s){return s.trim().normalize('NFKC').toLowerCase()}
const existingLabel=(name,labels)=>labels.findIndex(t=>t!==null&&normalized(t)===normalized(name))
function legalLabel(name){
  if(!name||name.length>32||['全部','未打标签','有存料','我方欠料'].includes(name)){fail('请填写 1 至 32 个字符的标签，避开系统筛选名称。');return false}
  return true
}
function editLabels(i,resume=null,title='新增存料卡',own=false){
  if(i!==-1&&!activeVendor(i))return
  const isNew=i===-1
  editDraft={i,resume,labels:directory.labels.slice(),picked:isNew?[]:directory.links[i].slice()}
  pop(isNew?title:'编辑存料卡',
    '<div class="tagEditor">'+field('vendor','存料卡名称','text','maxlength="48" autocomplete="off" placeholder="如 甲展厅、乙料商" value="'+(isNew?(own?'本店库存':''):displayName(i))+'"',true)+
    profileField(isNew?(own?'本店':'未分类'):directory.profiles[i].type,isNew, !isNew&&!isParty(i))+
    (isNew?'<p class="note">本店仅用于存放金料。选择公司或个人会同时建立往来档案。已有档案可在「往来方」中开通存料卡。</p>':'')+
    (local&&isNew&&!resume&&!data.length?'<div class="block">'+field('initialMg','已有存料（克，选填）','number','step="0.001" min="-99999999" max="99999999" placeholder="从零开始可留空"')+'<p class="note">记入期初，欠料填负数。已计入期初的黄金不用再记采购。</p></div>':'')+
    (!isNew&&hasHistory(i)?'<p class="note">改名后，历史流水也会显示新名称。原单、打款和图片保留。</p>':'')+
    '<details class="tagHeader"'+(editDraft.picked.length?' open':'')+'><summary>存料卡标签<small id="numTags" aria-live="polite"></small></summary>'+
    '<div id="picker"></div><div id="suggestions" class="row wrap"></div><div class="row newtag"><input class="grow" id="tagText" aria-label="新标签名称" placeholder="输入自定义标签" autocomplete="off" maxlength="32"><button class="compact" onclick="addLabel()">＋ 添加</button></div></details><div class="error" id="err" role="alert"></div><p class="note">'+(online?'保存后上传至联网账本。':local?'仅保存在本机，记得定期备份。':'示例账本刷新后重置，需保留请切换到本机账本。')+'</p>'+(isNew?'':btn(hasHistory(i)?'停用存料卡':'删除存料卡','confirmRemoveVendor('+i+')','action warn'))+'</div>',
    btn('取消','dlg.close()')+btn(resume?'保存并继续':isNew?'保存存料卡':'保存修改','saveLabels()','primary grow'))
  $('tagText').onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'){e.preventDefault();addLabel()}}
  drawEdit()
}
function drawEdit(){
  const {labels,picked}=editDraft
  $('numTags').textContent=picked.length?'已选 '+picked.length+' 个':'选填 · 可多选'
  $('picker').innerHTML=labels.map((txt,k)=>txt===null?'':chip('<span>'+esc(txt)+'</span>',picked.includes(k),'toggleLabel('+k+')')).join('')
  $('suggestions').innerHTML=['展厅','板料','旧料','提纯','常用'].filter(s=>existingLabel(s,labels)<0).map(s=>btn('＋ '+s,"$('tagText').value='"+s+"';addLabel()",'compact plain')).join('')
  $('err').textContent=''
}
function toggleLabel(k){
  const fromKey=document.activeElement?.matches('#picker button:focus-visible')
  const p=editDraft.picked
  editDraft.picked=p.includes(k)?p.filter(x=>x!==k):[...p,k];drawEdit()
  if(fromKey)$('picker').querySelectorAll('button')[editDraft.labels.slice(0,k).filter(Boolean).length]?.focus({preventScroll:true})
}
function addLabel(){
  const text=val('tagText');if(!legalLabel(text))return false
  let k=existingLabel(text,editDraft.labels)
  if(k<0)k=editDraft.labels.push(text)-1
  if(!editDraft.picked.includes(k))editDraft.picked.push(k)
  $('tagText').value='';drawEdit();return true
}
async function storeDirectory(dir,description,initial=0){
  syncCardOrder(dir)
  dir.log.push(now()+' · '+operatorName+' · '+description)
  const balances=dir.names.map((_,i)=>opening[i]??initial)
  if(local){if(!await persist([],balances,dir))return false}
  else{demoDirectory=dir;directory=dir;opening=balances}
  acc=directory.names
  selection=selection.filter(k=>k<0||directory.labels[k]!=null)
  return true
}
async function saveLabels(){
  if(writing)return
  if(val('tagText')&&!addLabel())return
  const next=structuredClone(directory)
  let {i,picked,labels,resume}=editDraft
  const isNew=i===-1
  const name=val('vendor')
  if(!name||name.length>48)return fail('请填写 1 至 48 个字符的存料卡名称。')
  const type=val('profileType')
  const other=acc.findIndex((n,j)=>j!==i&&n&&normalized(n)===normalized(name))
  if(other>=0)return fail(directory.archived.includes(other)?'同名档案已停用，请先恢复。':isStock(other)?'已有同名存料卡，请查看原卡。':'已有同名往来方，请从往来明细开通存料卡。')
  const initial=$('initialMg')
  if(initial&&!initial.reportValidity())return
  const mg=initial?Math.round(num('initialMg')*1000):0
  const old=acc[i]
  if(isNew){i=next.names.push(name)-1;next.links.push([])}
  else{if(!activeVendor(i))return;next.names[i]=name}
  next.profiles[i]={type,stock:true}
  const before=next.links[i].map(k=>next.labels[k]).join('、')
  next.links[i]=picked.map(k=>{
    if(k<next.labels.length&&next.labels[k]===labels[k])return k
    return next.labels.push(labels[k])-1
  })
  const after=picked.map(k=>labels[k]).join('、')
  const change=isNew?'新增存料卡 '+name:old!==name?'存料卡改名 '+old+' → '+name:'编辑存料卡 '+name
  if(!await storeDirectory(next,change+' · 标签 '+(before||'无')+' → '+(after||'无'),mg))return
  if(!matched().includes(i)){selection=[];nameQuery=''}
  dlg.close();render()
  if(resume)return resume(i)
  toast(isNew?'已新增存料卡':'存料卡已保存')
}
function manageLabels(){
  pop('管理标签','<p class="sub">更名或删除会影响本账本内所有使用该标签的存料卡。仅给一家取消标签，请从卡内编辑。</p><div class="block">'+(tagIds().map(k=>'<div class="bar manageLine"><span class="grow">'+labelName(k)+' <small>· '+usage(k)+' 张</small></span>'+btn('改名','changeTag('+k+',false)','plain compact')+btn('删除','changeTag('+k+',true)','plain warn compact')+'</div>').join('')||'<p>暂无自定义标签</p>')+'</div>'+btn('新建标签','changeTag(-1,false)','action')+'<details class="block"><summary>往来方与标签操作记录</summary>'+directory.log.slice().reverse().map(l=>'<div class="note">'+esc(l)+'</div>').join('')+'</details>',btn('返回筛选','openFilter()','primary grow'))
}
function changeTag(k,remove){
  const fresh=k<0
  const message=fresh?'':('<div class="notice full">「'+labelName(k)+'」关联 '+usage(k)+' 张存料卡。'+(remove?'删除后将解除所有关联，存料卡、流水和凭证仍保留。':'更名会同步更新这些存料卡的标签。')+'</div>')
  formOpen(fresh?'新建标签':remove?'删除标签':'修改标签名称',message+(remove?'':field('rename','标签名称','text','maxlength="32" value="'+(fresh?'':labelName(k))+'"',true)),
    async()=>{
      const next=structuredClone(directory)
      const name=remove?'':val('rename')
      if(!remove){
        if(!legalLabel(name))return
        const other=existingLabel(name,next.labels)
        if(other>=0&&other!==k)return fail('同名标签已存在，请选用原标签。')
        if(fresh)next.labels.push(name);else next.labels[k]=name
      }else{
        next.labels[k]=null;next.links=next.links.map(set=>set.filter(n=>n!==k))
      }
      if(!await storeDirectory(next,fresh?'新建标签 '+name:(remove?'删除标签 ':'更名 ')+directory.labels[k]+' · '+usage(k)+' 张'+(remove?'':' → '+name)))return
      render();manageLabels()
    },'manageLabels()',remove?'确认删除':'保存')
}

function confirmRemoveVendor(i){
  if(!activeVendor(i))return
  const used=hasHistory(i)
  const message=used?'停用后，这张卡和关联往来方都不再参与新记账，结存仍计入全账，历史记录、打款和图片保留，可在首页恢复。':'这张卡没有期初和流水。关联往来档案将一起删除，无法恢复，其他存料卡不受影响。'
  pop(used?'停用存料卡':'删除存料卡','<div class="summary"><h3>'+displayName(i)+'</h3>今日结存 '+grams(balances(currentDay())[i])+' 克</div><p class="note">'+message+'</p>',
    btn('取消','editLabels('+i+')')+btn(used?'确认停用':'确认删除','removeVendor('+i+')','primary grow'))
}
async function removeVendor(i){
  if(writing||!activeVendor(i))return
  const next=structuredClone(directory),used=hasHistory(i)
  if(used)next.archived.push(i)
  else{next.names[i]=null;next.links[i]=[];next.profiles[i]=null}
  if(!await storeDirectory(next,(used?'停用':'删除')+'存料卡 '+acc[i]))return
  dlg.close();selection=[];nameQuery='';reset();render()
  toast(used?'存料卡已停用，原有结存保留':'存料卡已删除')
}
function archivedVendors(){
  const b=balances(date)
  pop('已停用的存料卡','<p>结存计入全账。恢复后可继续记账。</p>'+directory.archived.filter(isStock).map(i=>
    '<div class="bar block"><button class="grow plain" onclick="dlg.close();showAccount('+i+')">'+displayName(i)+'<br>'+grams(b[i])+' 克 · 查看流水</button>'+
      btn('恢复','restoreVendor('+i+')')+'</div>').join(''),btn('返回','dlg.close()','primary grow'))
}
async function restoreVendor(i){
  if(writing||!directory.archived.includes(i))return
  const next=structuredClone(directory)
  next.archived=next.archived.filter(id=>id!==i)
  if(!await storeDirectory(next,'恢复存料卡 '+acc[i]))return
  selection=[];nameQuery='';dlg.close();render();toast('存料卡已恢复')
}

// Only original, untouched placeholders qualify for bulk removal.
function unusedExamples(){
  return originalNames.flatMap((name,i)=>activeVendor(i)&&acc[i]===name&&!directory.links[i].length&&!hasHistory(i)?[i]:[])
}
function confirmCleanExamples(){
  if(!local)return
  const ids=unusedExamples()
  if(!ids.length)return
  pop('清理示例存料卡','<p>仅删除下面 '+ids.length+' 张没有期初、流水和标签的示例存料卡。删除后无法恢复。</p><div class="summary block">'+ids.map(i=>'<p>'+displayName(i)+'</p>').join('')+'</div>',
    btn('取消','manage()')+btn('确认删除 '+ids.length+' 张','cleanExamples()','primary grow'))
}
async function cleanExamples(){
  if(!local||writing)return
  const ids=unusedExamples()
  if(!ids.length)return
  const next=structuredClone(directory)
  for(const i of ids){next.names[i]=null;next.profiles[i]=null}
  if(!await storeDirectory(next,'清理示例存料卡 '+ids.map(i=>acc[i]).join('、')))return
  dlg.close();selection=[];nameQuery='';reset();render()
  toast('已删除 '+ids.length+' 张示例存料卡')
}
