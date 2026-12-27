// Form modes only. Direct delivery posts one purchase, pickup posts one transfer.
const DIRECT=7,TO_SHOP=8
const entryKinds=kinds.map((name,i)=>i===3?'账外取出':i===2?'账外存入':name)
let entry
function create(type=0,source=account,quick=false,weightMg=0,party=-1){
  if(source>=0&&!activeVendor(source))return
  if(masked){pop('已隐藏数字','记账前需要显示克重，以便核对余额。',btn('取消','dlg.close()')+btn('显示并记账','masked=false;render();create('+[type,source,quick,weightMg,party]+')','primary'));return}
  const toShop=type===TO_SHOP
  if(toShop)type=1
  const ids=vendorIds()
  if(!ids.length)return editLabels(-1,i=>create(type,i,quick,weightMg,party),party>=0?'建立库存后继续':'新增存料卡',party>=0)
  if(ids.length===1&&type===1&&!toShop){
    return editLabels(-1,i=>{
      create(type,ids[0],quick,weightMg)
      $('target').value=String(i)
      recalc()
    },'添加转入方')
  }
  const fixed=source!==-1
  entry={type,toShop,source:type===1?-1:source,locked:false,full:false,manual:false}
  const day=currentDay()
  const headline=toShop?'提回本店':fixed||quick?(type===DIRECT?'直送采购':'记'+entryKinds[type]):'记一笔'
  const dayInput='<label class="entry-day bar full">日期<input id="day" type="date" required min="2000-01-01" max="'+day+'" value="'+day+'"></label>'
  const category=fixed||quick?'':'<div class="full"><label class="kind-title">业务类型</label><input type="hidden" id="kind" value="'+type+'"><div class="kind-grid" role="group" aria-label="业务类型">'+entryKinds.map((n,i)=>'<button type="button" class="kind-choice" aria-pressed="'+(i===type)+'" onclick="changeKind('+i+')"><span class="kind-symbol" aria-hidden="true">'+['＋','⇄','↓','↑','◇','¥','↗'][i]+'</span>'+n+'</button>').join('')+'</div></div>'
  formOpen(headline,category+(date!==day?'<p class="notice full">正在查看历史余额，这笔默认记在 '+day+'。</p>':'')+
    '<div class="grid full" id="parties"></div>'+
    '<div id="numbers" class="full">'+
      '<div class="amount-line"><label id="weightLabel" for="weight"></label><input id="weight" type="text" inputmode="decimal" required placeholder="0.000"><span>克</span></div>'+
      '<div id="outgoing"></div>'+
      '<div id="prices">'+
        '<div class="amount-line"><label for="price">单价</label><input id="price" type="text" placeholder="选填" inputmode="decimal" enterkeyhint="done"><span>元/克</span></div>'+
        '<div class="amount-line total-box"><label for="amount">总金额</label><input id="amount" type="text" placeholder="自动计算" inputmode="decimal" aria-describedby="estimate"><span>元</span></div>'+
        '<div class="bar wrap"><div id="estimate" aria-live="polite"></div><button id="autoAmount" type="button" onclick="restoreAmount()" hidden>恢复自动计算</button></div>'+
      '</div><button type="button" class="compact" id="useAll" hidden onclick="fillAll()">全部转出</button></div>'+
    '<label class="full" id="exchange">兑换用途<select id="purpose"><option>换首饰</option><option>换金条</option><option>其他兑换</option></select></label>'+
    '<label class="full" id="useLine">自用用途<select id="usePurpose"><option>店内用料</option><option>加工用料</option><option>样品用料</option><option>其他自用</option></select></label>'+
    '<div class="full" id="effect"></div><div class="full" id="checks"></div>'+
    dayInput+'<label class="full" id="materialLine">料型（选填）<select id="material"><option value="">不区分</option><option>板料</option><option>旧料</option><option>散料</option></select></label><label class="full">备注（选填）<textarea aria-label="备注" id="note" maxlength="80" rows="1" placeholder="如 已按折纯克重结算"></textarea></label><div class="full" id="tip"></div>',
    submitEntry,'cancelEntry()','保存')
  dlg.querySelector('.dhead button').onclick=cancelEntry
  dlg.classList.add('booking-screen')
  dlg.querySelector('.dhead h2').insertAdjacentHTML('afterend','<div class="entry-context"></div>')
  $('form').classList.add('booking')
  mountKindChoice()
  attachPad()
  $('numericHint').insertAdjacentHTML('beforebegin','<div id="stockPreview" role="status"></div>')
  $('amount').onblur=()=>{if(!val('amount')&&entry.manual)restoreAmount()}
  $('numbers').onkeydown=e=>{
    if(e.key!=='Enter'||e.isComposing||e.target.tagName!=='INPUT')return
    e.preventDefault()
    if(e.target.id==='weight'&&!$('prices').hidden)$('price').focus()
    else if(!closePad())e.target.blur()
  }
  if(weightMg)$('weight').value=(weightMg/1000).toFixed(3)
  $('form').oninput=e=>{
    const id=e.target.id
    if(id==='weight')entry.full=false
    if(id==='amount')entry.manual=true
    if(id==='kind')return
    if(id==='day'&&entry.full){entry.full=false;$('weight').value=''}
    recalc()
  }
  buildFields(source)
  if([0,5].includes(type)&&activeParty(party)){
    if(source<0&&ids.length>1){
      const stock=type===0&&activeVendor(party)?party:ids.find(i=>!isParty(i))
      if(stock!=null)$('source').value=stock
    }
    $(type===5?'buyer':'seller').value=party
    entry.partyChosen=true
    recalc()
  }
}
function cancelEntry(){
  if(writing)return
  if(!['weight','price','amount','note','material'].some(val))return dlg.close()
  return nativeMenu($('form'),{
    title:'这笔还没保存',message:'放弃后，刚填的内容会清空。',destructive:true,items:['放弃这笔'],cancel:'继续填写'
  },()=>dlg.close(),()=>$('discardEntry').showModal())
}
function mountKindChoice(){
  const group=dlg.querySelector('.kind-grid')
  if(group)mountChoice(group,'业务类型',entryKinds,entry.type,changeKind)
}
function changeKind(i){
  if(entry.type===i)return
  closePad()
  if(i===1&&vendorIds().length===1)return create(1,-1,true)
  entry.type=i;entry.full=false;entry.manual=false;$('kind').value=i
  $('weight').value=$('price').value=$('amount').value=$('material').value=''
  dlg.querySelectorAll('.kind-choice').forEach((b,k)=>b.setAttribute('aria-pressed',String(i===k)))
  mountKindChoice()
  buildFields()
}
let pickField='',pickTag=-1,pickKeys=new Map()
const picker=$('supplierPicker')
function pinyinOf(name){
  if(!pickKeys.has(name)){
    const key=window.GoldNative?.supplierKeys?.(name)||{full:name.toLowerCase(),initial:name.toLowerCase(),group:/^[a-z]/i.test(name)?name[0].toUpperCase():'#'}
    pickKeys.set(name,key)
  }
  return pickKeys.get(name)
}
function vendorControl(id,title,fixed=false){
  const content='<span class="vendor-name"></span><span class="vendor-balance"></span>'
  const body=fixed?'<div class="vendor-fixed" id="'+id+'Btn">'+content+'</div>':
    '<input type="hidden" id="'+id+'" value=""><button type="button" id="'+id+'Btn" class="vendor-trigger" onclick="openSupplier(&quot;'+id+'&quot;)">'+content+icon('next')+'</button>'
  return '<div class="party full"><label id="'+id+'Title" for="'+id+'Btn">'+title+'</label>'+body+'</div>'
}
function showVendor(id,i,base){
  const el=$(id+'Btn'),name=el.querySelector('.vendor-name')
  name.textContent=i===null?'选择存料卡':acc[i]
  name.classList.toggle('placeholder',i===null)
  el.querySelector('.vendor-balance').textContent=i===null?'':(base[i]<0?'欠料 ':'结存 ')+g(Math.abs(base[i]))+' 克'
}
function sourceId(){return entry.source<0?num('source'):entry.source}
function otherVendor(id){
  return id==='target'?sourceId():$('target')?num('target'):null
}
const partyField=id=>id==='buyer'||id==='seller'||entry.type===DIRECT&&id==='target'
// 提回本店只限制选卡范围，仍由原转存单完成两卡记账。
function eligibleStock(id,i){
  return activeVendor(i)&&(!entry.toShop||isParty(i)===(id==='source'))
}
function needsShop(){return entry.toShop&&!vendorIds().some(i=>!isParty(i))}
function openSupplier(id){
  closePad()
  pickField=id;pickTag=-1
  const party=entry.toShop&&id==='target'?'本店库存卡':partyField(id)?'往来方':'存料卡'
  picker.setAttribute('aria-label','选择'+party)
  picker.innerHTML='<div class="pickhead"><div class="bar"><h2>'+$(id+'Title').textContent+'</h2>'+btn('＋ 新增','quickVendor()','compact')+''+btn('取消','closeSupplier()','plain compact')+'</div><div class="picksearch">'+icon('search')+'<input id="pickSearch" type="search" autocomplete="off" placeholder="名称、拼音或首字母" aria-label="搜索'+party+'"  oninput="drawSuppliers()"></div><div class="picktags" id="pickTags"></div></div><div class="picklist" id="pickList" role="list"></div>'
  if(!picker.open)picker.showModal()
  if(id==='target'&&needsShop())return quickVendor()
  drawSuppliers()
}
function quickVendor(){
  const shop=entry.toShop&&pickField==='target'
  const firstShop=shop&&needsShop()
  const name=val('pickSearch')||(firstShop?'本店库存':'')
  const party=shop?'本店库存卡':partyField(pickField)?'往来方':'存料卡'
  const profile=profileField(shop?'本店':'未分类',!entry.toShop&&!partyField(pickField),shop,'quickType')
  picker.innerHTML='<div class="pickhead"><h2>新增'+party+'</h2>'+field('quickName',party+'名称','text','maxlength="48" autocomplete="off" value="'+esc(name)+'"')+profile+'<div class="error" id="pickError"></div><div class="bar">'+(firstShop?btn('取消','closeSupplier()'):btn('返回','openSupplier(pickField)'))+btn('保存并选用','saveQuickVendor()','primary')+'</div></div>'
  $('quickName').focus()
}
async function saveQuickVendor(){
  if(writing)return
  const name=val('quickName')
  if(!name||name.length>48)return $('pickError').textContent='请填写名称。'
  const error=partyError(name,-1)
  if(error)return $('pickError').textContent=error
  picker.inert=true
  try{
    if(!await storeParty(name,val('quickType'),!partyField(pickField)))return $('pickError').textContent=$('err').textContent
    chooseSupplier(acc.length-1);render()
  }finally{picker.inert=false}
}
picker.addEventListener('cancel',e=>{if(writing)e.preventDefault()})
function closeSupplier(){if(picker.open)picker.close()}
function changePickTag(k){pickTag=k;drawSuppliers()}
function drawPickTags(title,labels){
  const group=$('pickTags')
  const choices=[[-1,'全部'],...labels.flatMap((v,i)=>v==null?[]:[[i,v]])]
  if(GoldNative.browser===false){
    // An unbounded tag list uses the WebView's system picker.
    group.hidden=choices.length===1
    group.innerHTML='<select aria-label="'+title+'">'+choices.map(([i,v])=>
      '<option value="'+i+'" '+(pickTag===i?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select>'
    group.firstChild.onchange=e=>changePickTag(Number(e.target.value))
    return
  }
  group.innerHTML=choices.map(([k,v])=>'<button type="button" aria-pressed="'+(pickTag===k)+'" onclick="changePickTag('+k+')">'+esc(v)+'</button>').join('')
}
function drawSuppliers(){
  if(partyField(pickField))return drawPartyPicker()
  const q=$('pickSearch').value.trim().toLowerCase().replace(/\s/g,'')
  const exclude=otherVendor(pickField)
  const selected=num(pickField)
  const current=balances(val('day'))
  drawPickTags('存料卡标签',directory.labels)
  const ids=vendorIds().filter(i=>{
    if(!eligibleStock(pickField,i))return false
    const name=acc[i],k=pinyinOf(name)
    return i!==exclude&&(pickTag===-1||directory.links[i]?.includes(pickTag))&&(!q||[name.toLowerCase().replace(/\s/g,''),k.full,k.initial].some(x=>x.includes(q)))
  })
  if(!ids.length){$('pickList').innerHTML='<p class="pickempty">'+(exclude!==null&&vendorIds().length<2?'转存需要两张存料卡，请先在首页新增。':'没有匹配的存料卡，试试其他关键词。')+'</p>';return}
  const preferred=[]
  if(!q&&pickTag===-1){
    const pinned=directory.labels.indexOf('常用')
    if(pinned>=0)for(const i of ids)if(directory.links[i]?.includes(pinned)&&preferred.length<6)preferred.push(i)
    for(const r of [...data].reverse()){
      if(r.voided)continue
      for(const i of [r.a,r.b])if(ids.includes(i)&&!preferred.includes(i)&&preferred.length<6)preferred.push(i)
      if(preferred.length>=6)break
    }
  }
  const item=i=>'<button type="button" class="pickitem" role="listitem" onclick="chooseSupplier('+i+')"><span class="pickavatar">'+esc(acc[i].slice(0,1))+'</span><span class="grow"><span class="pickname">'+esc(acc[i])+'</span><span class="pickmeta">'+([...(masked?[]:[g(current[i])+' 克']),...(directory.links[i]||[]).map(k=>esc(directory.labels[k])).filter(Boolean).slice(0,3)]).join(' · ')+'</span></span><span class="pickcheck" aria-hidden="true">'+(i===selected?'✓':'›')+'</span></button>'
  const collator=new Intl.Collator('zh-CN-u-co-pinyin')
  const sorted=ids.filter(i=>!preferred.includes(i)).sort((a,b)=>pinyinOf(acc[a]).group.localeCompare(pinyinOf(acc[b]).group)||collator.compare(acc[a],acc[b]))
  let html=preferred.length?'<div class="pickgroup">常用 / 最近使用</div>'+preferred.map(item).join(''):''
  let group=''
  for(const i of sorted){const next=pinyinOf(acc[i]).group;if(next!==group){group=next;html+='<div class="pickgroup">'+esc(group)+'</div>'}html+=item(i)}
  $('pickList').innerHTML=html
  $('pickList').scrollTop=0
}
function chooseSupplier(i){
  if(partyField(pickField)){
    if(!activeParty(i)||entry.type===DIRECT&&i===sourceId())return
    entry.partyChosen=true
  }else if(!eligibleStock(pickField,i)||i===otherVendor(pickField))return
  if(pickField==='source'&&entry.full&&sourceId()!==i){
    $('weight').value='';entry.full=false
  }
  if(pickField==='source'&&entry.type===0&&!entry.partyChosen)$('seller').value=activeParty(i)?i:''
  $(pickField).value=String(i)
  closeSupplier();recalc()
}
function buildFields(initial=-1){
  const {type,source}=entry
  entry.partyChosen=false
  const title=source<0?['存入哪张卡','转出卡','存入哪张卡','取出卡','兑换扣料卡','从哪张卡扣料','自用扣料卡','直接收料方'][type]:
    ['采购入库卡','从这里转出','存入','取出','兑换','销售扣料','自用扣料','直接收料方'][type]
  $('form').classList.toggle('transfer',type===1)
  $('outgoing').innerHTML=''
  $('parties').innerHTML=type===1?vendorControl('target',entry.toShop?'本店库存卡':'转入方'):
    vendorControl('source',title,source>=0)+(type===DIRECT?vendorControl('target','实际卖方'):'')
  if(type===5)$('parties').insertAdjacentHTML('beforeend',vendorControl('buyer','卖给谁 · 买方'))
  if(type===0)$('parties').insertAdjacentHTML('beforeend',vendorControl('seller','向谁买料 · 卖方'))
  if(type===1){
    $('outgoing').innerHTML=vendorControl('source','转出方')
    if(initial>=0)$('source').value=String(initial)
    if(entry.toShop){
      for(const id of ['target','source']){
        const ids=vendorIds().filter(i=>eligibleStock(id,i))
        if(ids.length===1)$(id).value=String(ids[0])
      }
    }
  }
  if(type!==1&&source<0&&vendorIds().length===1)$('source').value=String(vendorIds()[0])
  if(type===0&&activeParty(sourceId()))$('seller').value=sourceId()
  $('weightLabel').textContent=entry.toShop?'提金克重':type===4?'实际扣料':type===1?'转存克重':'克重'
  $('prices').hidden=![0,5,DIRECT].includes(type)
  $('amount').required=type===5
  $('useLine').hidden=type!==6
  $('form').querySelector('[for=price]').textContent=type===5?'销售单价':'单价'
  $('form').querySelector('[for=amount]').textContent=type===5?'应收金额':'总金额'
  $('weight').enterKeyHint=$('prices').hidden?'done':'next'
  $('price').disabled=$('amount').disabled=$('prices').hidden
  $('exchange').hidden=type!==4
  $('materialLine').hidden=$('prices').hidden
  $('tip').textContent=['向个人回收或向公司采购都在这里记。只增加所选存料卡的结存。带回店内请选择本店库存。','两家只记一笔，总克重不变。这里只记账。','仅记账外已有的黄金。从其他家转来请用转存。','只记离开本账的黄金。提回店内用转存，销售和自用请勿重复扣料。','只记实际扣掉的黄金，不含工费。','从所选账户扣料。应收必填，保存后登记实收，请勿重复记取出。','自用会减少全账结存，不产生销售额。仅更换存放地点请用转存。','仅用于卖方未挂账、直接交给收料方的采购。'][type]
  $('useAll').textContent=entry.toShop||type===3?'全部提金':type===1?'全部转出':'全部扣料'
  dlg.querySelector('[form="form"]').textContent='保存'+(type===DIRECT?'直送采购':entryKinds[type])
  recalc()
}
function fillAll(){
  const a=sourceId()
  if(a===null)return
  const n=balances(val('day'))[a]
  if(n<=0)return
  $('weight').value=(n/1000).toFixed(3);entry.full=true;recalc()
}
function draftRow(){
  const n=sourceId(),other=$('target')?num('target'):null,t=entry.type
  const w=Math.round(num('weight')*1000)
  if(!val('day')||n===null||!eligibleStock('source',n)||!Number.isSafeInteger(w)||w<=0||(t===1&&(!eligibleStock('target',other)||other===n)))return null
  const note=t===4||t===6?[val(t===4?'purpose':'usePurpose'),val('note')].filter(Boolean).join(' · '):val('note')
  const r=buildRow(t===DIRECT?0:t,val('day'),t===DIRECT?other:n,t===1?other:n,w,note,$('prices').hidden?null:num('price'),!$('prices').hidden&&val('amount')?Math.round(num('amount')*100):null)
  if(t===5){
    r.buyer=num('buyer')
    if(!activeParty(r.buyer)||!r.total)return null
  }
  if(t===0){
    r.a=num('seller')
    if(!activeParty(r.a))return null
  }
  if((t===0||t===5||t===DIRECT)&&$('material')?.value)r.material=val('material')
  if(t===DIRECT){if(!activeParty(other)||other===n)return null;r.direct=true}
  return r
}
// Multiply milligrams by 1/10000 yuan per gram, then round half up once to cents.
function calculatedCents(){
  if(!num('price')||!num('weight')||!$('price').validity.valid||!$('weight').validity.valid)return null
  const mg=BigInt(Math.round(num('weight')*1000)),rate=BigInt(Math.round(num('price')*10000))
  return Number((mg*rate+50000n)/100000n)
}
function restoreAmount(){
  entry.manual=false
  recalc()
}
function updateAmount(){
  if($('prices').hidden)return
  const cents=calculatedCents()
  const input=$('amount')
  const outside=cents!==null&&(cents<1||cents>99999999900)
  if(!entry.manual)input.value=cents===null||outside?'':(cents/100).toFixed(2)
  const error=outside&&!entry.manual?'计算结果超出范围，请核对克重和单价，或按单据填写。':''
  input.setCustomValidity(error||numericError(input))
  $('autoAmount').hidden=!entry.manual||cents===null||outside
  $('estimate').textContent=error||(entry.manual?
    (val('amount')?'按手填金额保存':'未填总金额')+(cents===null?'':'，计算值 '+money(cents)):
    cents===null?'填单价自动计算，也可直接填总额':'已自动计算，可按单据修改')
}
function recalc(){
  for(const id of ['weight','price'])$(id).setCustomValidity(numericError($(id)))
  updateAmount()
  const a=sourceId(),base=balances(val('day'))
  const invalid=$('numbers').querySelector('.amount-line input:enabled:invalid')
  const r=invalid?null:draftRow()
  showVendor('source',a,base)
  if(entry.type===5||entry.type===0){
    const id=entry.type===5?'buyer':'seller',i=num(id),name=$(id+'Btn').querySelector('.vendor-name')
    name.textContent=acc[i]||'选择或新增往来方'
    name.classList.toggle('placeholder',i===null)
  }
  const target=$('target')?num('target'):null
  if(entry.type===DIRECT)$('targetBtn').querySelector('.vendor-name').textContent=acc[target]||'选择或新增往来方'
  else if($('target'))showVendor('target',target,base)
  const context=dlg.querySelector('.entry-context')
  const vendor=i=>'<span>'+displayName(i)+'</span>'
  context.innerHTML=a===null?'':target===null?vendor(a):
    entry.type===DIRECT?vendor(target)+' → '+vendor(a):vendor(a)+' → '+vendor(target)
  $('err').textContent=''
  const enteringZero=invalid&&invalid===document.activeElement&&/^0\.?$/.test(invalid.value)
  $('numericHint').textContent=invalid?.validity.customError&&!enteringZero?invalid.validationMessage:''
  for(const input of $('numbers').querySelectorAll('.amount-line input')){
    input.closest('.amount-line').classList.toggle('has-value',!!input.value)
    input.classList.toggle('long-number',input.value.length>8)
  }
  $('useAll').hidden=!([1,3,5,6].includes(entry.type)&&a!==null&&base[a]>0)
  const preview=$('stockPreview')
  preview.textContent=entry.type===3?'转到账外会减少全账库存':entry.toShop?'提回本店 · 全账总量不变':''
  preview.classList.toggle('leaving',entry.type===3)
  if(target===null&&needsShop()){
    $('targetBtn').querySelector('.vendor-name').textContent='＋ 建立本店库存'
  }

  $('effect').innerHTML=''
  const warnings=[]
  if(r){
    const ids=r.t===1?[r.a,r.b]:[r.b]
    const total=base.reduce((s,n)=>s+n,0)
    const net=ids.reduce((n,i)=>n+diff(r,i),0)
    if(r.t===1||net<0){
      const label=r.t===1?'转存后全账':r.t===3?'转到账外后全账':kinds[r.t]+'后全账'
      preview.textContent=label+' '+g(total+net)+' 克'+(net===0?' · 不变':'')
    }
    let html='<div class="summary impact"><h3>保存后</h3>'
    for(const i of ids){
      const before=base[i],after=before+diff(r,i)
      html+=kv((r.t===1?(i===r.a?'转出 · ':'转入 · '):'')+acc[i],g(before)+' → '+g(after)+' 克')
      if(after<0&&after<before)warnings.push('保存后我方欠'+acc[i]+' '+g(-after)+' 克，确认记账。')
    }
    html+=kv('全账净结存',g(total+net)+' 克'+(net===0?' · 不变':''))
    if(r.t===0)html+=kv('卖方',acc[r.a])+kv('本单应付',money(r.total))
    if(r.t===5)html+=kv('买方',acc[buyerOf(r)])+kv('本单应收',money(r.total))
    if(r.d!==currentDay()){
      const cur=balances(currentDay())
      html+='<p class="note">补记后今日结存 · '+ids.map(i=>displayName(i)+' '+g(cur[i]+diff(r,i))+' 克').join('，')+'</p>'
      for(const i of ids)if(cur[i]+diff(r,i)<0&&diff(r,i)<0&&base[i]+diff(r,i)>=0)warnings.push('本次补记会导致今天欠料或增加欠料，确认继续。')
    }
    $('effect').innerHTML=html+'</div>'
    const dup=data.find(x=>!x.voided&&x.t===r.t&&x.d===r.d&&x.w===r.w&&x.a===r.a&&x.b===r.b&&tradeParty(x)===tradeParty(r))
    if(dup)warnings.push('已有同日、同方向、同重量的单据 '+dup.id+'，确认这是另一笔。')
    // Only compare outgoing stock. A transfer into this card is not a second deduction.
    const withdrawal=diff(r,a)<0&&data.find(x=>x.d===r.d&&x.w===r.w&&
      (r.t===3?x.t!==3:x.t===3)&&diff(x,a)<0)
    if(withdrawal)warnings.push('同日这张卡已有'+kinds[withdrawal.t]+'单 '+withdrawal.id+' 扣减 '+g(r.w)+' 克。若是同一批，请勿重复扣料。确认这是另一笔。')
  }
  if(entry.type===DIRECT)warnings.push('卖方没有记存料，这笔业务没有另记采购或转存。')
  const key=JSON.stringify(warnings)
  if($('checks').dataset.key!==key){
    $('checks').dataset.key=key
    $('checks').innerHTML=warnings.map(w=>'<label class="notice accept"><input type="checkbox" required><span>'+esc(w)+'</span></label>').join('')
  }
}
async function submitEntry(){
  if(writing||entry.locked)return
  if(entry.type===1&&num('target')===null)return openSupplier('target')
  if(sourceId()===null)return openSupplier('source')
  if(entry.type===5&&num('buyer')===null)return openSupplier('buyer')
  if(entry.type===0&&num('seller')===null)return openSupplier('seller')
  if($('target')&&num('target')===null)return openSupplier('target')
  if(!$('form').reportValidity())return
  const r=draftRow()
  if(!r)return fail('请检查往来方、存料卡和克重。')
  entry.locked=true
  r.logs.push([operatorName,now(),'登记'+(r.direct?'直送采购':kinds[r.t])+' '+g(r.w)+' 克'])
  if(!await commit(r)){entry.locked=false;return}
  if(r.d>date)date=r.d
  filter='全部';$('q').value=''
  render();savedEntry(r)
}

// Keep the numeric rows together after Android resizes the WebView for the keyboard.
function revealNumbers(){
  const box=$('numbers')
  if(!box?.contains(document.activeElement)||!dlg.open||picker.open)return
  const rect=box.getBoundingClientRect(),area=box.closest('.inside').getBoundingClientRect()
  if(entry.type===1&&area.height<340&&document.activeElement.id==='weight'){
    box.scrollIntoView({block:'start'})
  }else if(rect.height<=area.height){
    if(rect.top<area.top||rect.bottom>area.bottom)box.scrollIntoView({block:'center'})
  }else document.activeElement.scrollIntoView({block:'center'})
}
document.defaultView?.addEventListener('resize',revealNumbers)
dlg.addEventListener('cancel',e=>{
  if(dlg.classList.contains('booking-screen')){
    e.preventDefault()
    if(!closePad())cancelEntry()
  }
})
dlg.addEventListener('focusin',e=>{
  if(e.target.matches('.amount-line input')&&e.target.inputMode!=='none')requestAnimationFrame(revealNumbers)
})
function savedEntry(r){
  const b=balances(currentDay()),transfer=r.t===1,buy=r.t===0
  const ids=transfer?[r.a,r.b]:[r.b]
  const name=r.direct?'直送采购':kinds[r.t]
  const result='<div class="receipt"><div class="summary"><h2>'+subject(r)+'</h2><b>'+g(r.w)+' 克</b>'+
    (r.t===5?kv('应收金额',money(r.total)):'')+
    (buy&&r.total!=null?kv('总金额',money(r.total)):'')+
    '<h3>今日结存</h3>'+ids.map(i=>kv(acc[i],g(b[i])+' 克')).join('')+
    (transfer?'<p>两家都已更新，总克重不变。</p>':'')+'</div>'+
    '<p class="note">'+r.d+' · '+r.id+' · '+(online?'联网账本':local?'本机账本':'示例账本，刷新后重置')+'</p>'+
    (transfer?btn('继续转存','create(1,'+r.a+',true)','action'):'')+
    (buy?btn('转存这笔黄金','create(1,'+r.b+',true,'+r.w+')','action'):'')+
    (r.t===5?btn('登记收款','receiptPayment('+r.i+')','action primary'):'')+
    (buy?btn('添加打款记录','payment('+r.i+')','action'):'')+
    btn(icon('pic')+' 添加截图或单据照片','attach('+r.i+',-1)','action')+'</div>'
  pop(name+'已记好',result,btn('查看详情','detail('+r.i+')')+btn('完成','dlg.close()','primary grow'))
  dlg.classList.add('receipt-screen')
}

// A decimal pad for the three business values. Keep native entry for dates,
// supplier searches, notes and devices without a touch screen.
const numericRules={
  weight:[3,99999999,'克重'],
  price:[4,999999,'单价'],
  amount:[2,999999999,'总金额']
}
function numericError(input){
  const [places,max,title]=numericRules[input.id]
  if(!input.value)return ''
  if(!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(input.value)||Number(input.value)<=0||Number(input.value)>max)
    return title+'应大于 0，最大为 '+max
  return (input.value.split('.')[1]||'').length>places?title+'最多填 '+places+' 位小数':''
}
function attachPad(){
  dlg.querySelector('.foot').insertAdjacentHTML('beforebegin','<div role="alert" id="numericHint"></div>')
  const pad=document.createElement('div')
  pad.id='decimalPad';pad.hidden=true
  pad.setAttribute('role','group')
  pad.setAttribute('aria-label','数字键盘')
  pad.innerHTML=[...'123456789.0', '⌫'].map(key=>
    '<button type="button" data-key="'+key+'"'+(key==='⌫'?' aria-label="退格"':key==='.'?' aria-label="小数点"':'')+'>'+key+'</button>').join('')
  dlg.append(pad)
  const box=$('numbers')
  const close=dlg.querySelector('.foot .compact')
  close.onclick=()=>{if(!closePad())cancelEntry()}
  pad.onmousedown=e=>e.preventDefault()
  pad.onclick=e=>{
    const key=e.target.dataset.key,input=entry.input
    if(!key||!input)return
    let start=input.selectionStart,end=input.selectionEnd
    if(key==='⌫'&&start===end)start=Math.max(0,start-1)
    const insert=key==='⌫'?'':key==='.'&&start===0?'0.':key
    const next=input.value.slice(0,start)+insert+input.value.slice(end)
    if(key==='.'&&next.split('.').length>2)return
    input.focus({preventScroll:true})
    input.setRangeText(insert,start,end,'end')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  }
  function activate(e){
    const input=e.target
    if(input.tagName!=='INPUT'||input.inputMode!=='none')return
    entry.input=input
    pad.hidden=false
    dlg.classList.add('pad-open')
    close.textContent='收起键盘'
    requestAnimationFrame(revealNumbers)
  }
  box.addEventListener('focusin',activate)
  box.onclick=activate
  const usePad=GoldNative.browser!==false&&window.matchMedia?.('(pointer: coarse) and (min-height: 540px)').matches
  for(const input of box.querySelectorAll('.amount-line input')){
    input.inputMode=usePad?'none':'decimal'
    const clear=document.createElement('button')
    clear.type='button'
    clear.className='clear-number'
    clear.setAttribute('aria-label','清空'+numericRules[input.id][2])
    clear.innerHTML=icon('close')
    clear.onmousedown=e=>e.preventDefault()
    clear.onclick=()=>{
      input.focus()
      input.value=''
      input.dispatchEvent(new Event('input',{bubbles:true}))
    }
    input.after(clear)
  }
  $('form').addEventListener('focusin',e=>{
    // These buttons close the pad on click. Resizing on focus would move
    // them between pointer down and pointer up, swallowing the first tap.
    if(!box.contains(e.target)&&!e.target.closest('.date-choice,.vendor-trigger'))closePad()
  })
  $('form').addEventListener('invalid',e=>{
    if(!box.contains(e.target))closePad()
    // The WebView's validation bubble can cover the explanation and buttons.
    // Show the entire first unchecked warning after the keyboard closes.
    if($('checks').contains(e.target)){
      e.preventDefault()
      const first=Array.from($('form').elements).find(el=>el.willValidate&&!el.validity.valid)
      if(e.target!==first)return
      e.target.focus({preventScroll:true})
      e.target.closest('label').scrollIntoView({block:'center'})
    }
  },true)
}
function closePad(){
  const pad=$('decimalPad')
  if(!pad||pad.hidden)return false
  pad.hidden=true
  dlg.classList.remove('pad-open')
  dlg.querySelector('.foot .compact').textContent='取消'
  entry.input?.blur()
  entry.input=null
  return true
}
