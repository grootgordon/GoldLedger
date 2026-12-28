Object.assign(shapes,{
 eye:'M1.5 12Q12-4 22.5 12Q12 28 1.5 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 blind:'m3 3 18 18M2 12Q5 7 7 7M10 5Q17 4 22 12l-3 4M2 12q6 10 14 6',
 tune:'M3 7h5m4 0h9m-18 10h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
 label:'M3 3h9l10 10-9 9L3 12ZM9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
 buy:'M3 9h18v12H3zM8 9V7a4 4 0 0 1 8 0v2m-7 6h6m-3-3v6',
 move:'M3 7h17l-4-4M21 17H4l4 4',
 pickup:'M12 15V3m-5 5 5-5 5 5M4 14v6h16v-6',
 deposit:'M12 3v12m-5-5 5 5 5-5M4 14v6h16v-6',
 swap:'m2 9 5-6h10l5 6-10 12L2 9h20M12 3 8 9l4 12 4-12-4-6',
 sell:'M3 5h2l3 11h11l3-8H7M9 20h.3M18 20h.3M14 1v5m-2-2 2 2 2-2',
 more:'M5 12h.2M12 12h.2M19 12h.2'
})
const titleCase=t=>esc(t)
const grams=n=>masked?'••••':g(n)
const canAttach=(r,j)=>!!r&&!r.voided&&(j===-1||!!r.pays[j])
const canPost=()=>account<0||activeVendor(account)
const currentDay=()=>local?today():'2026-12-24'
let oldView=null
function balances(day){
  if(online&&day===today())return currentBalances.slice()
  const b=opening.slice()
  for(const row of data)if(row.d<=day&&!row.voided){
    b[row.b]+=diff(row,row.b)
    if(row.t===1)b[row.a]-=row.w
  }
  return b
}
function reset(){filter='全部';account=-1;$('q').value='';oldView=null}
function showAccount(i){
  if(i>=0){
    if(!isStock(i))return
    if(account<0){homeScroll=window.scrollY;oldView={date,filter,query:$('q').value}}
    account=i;filter='全部';$('q').value='';render();window.scrollTo(0,0)
  }else{
    account=-1;filter=oldView?.filter||'全部';$('q').value=oldView?.query||'';date=oldView?.date||date;oldView=null
    render();window.scrollTo(0,homeScroll)
  }
}
function due(){filter='待补凭证';$('q').value='';list();$('history').scrollIntoView({behavior:'smooth'})}
function allRows(){filter='全部';$('q').value='';list()}
function subject(r){
  if(r.t===1)return displayName(r.a)+' → '+displayName(r.b)
  if(r.t===0)return '向'+displayName(r.a)+'购料'+(r.a!==r.b?' · 存入'+displayName(r.b):'')
  if(r.t===5)return '卖给'+displayName(buyerOf(r))+' · 从'+displayName(r.b)+'扣料'
  if(r.t===6)return displayName(r.b)+' · 自用 · '+esc(r.note)
  return displayName(r.b)+' · '+(r.t===4?esc(r.note||'兑换'):kinds[r.t])
}
function render(){
  backupNotice()
  if(online&&overview)return renderOverview()
  const home=account===-1
  $('realMode').setAttribute('aria-pressed',String(local));$('demoMode').setAttribute('aria-pressed',String(!local))
  $('backup').hidden=!local
  $('bookToggle').hidden=!!online||!demoEnabled
  $('hint').textContent=local?'离线记账，请定期备份。':'示例刷新复原，保存请用本机账本。'
  $('footnote').textContent=online?'由服务端保存。其他设备记账后请刷新查看。':local?'清除数据或换机前请导出备份。':'示例数据刷新后重置。需保存请切换到本机账本，请勿上传真实回单。'
  $('bookBar').hidden=!!online||!demoEnabled
  if(demoEnabled&&!online)mountChoice($('bookToggle'),'切换账本',['示例账本','本机账本'],Number(local),i=>switchBook(i===1))
  const b=balances(date),sum=b.reduce((v,n)=>v+n,0),owe=b.reduce((v,n)=>v-Math.min(n,0),0)
  const pending=remindEvidence&&data.filter(r=>r.d<=date&&missing(r)&&(home||r.b===account||r.t===1&&r.a===account)).length
  const wave=Array.from({length:26},(_,i)=>'<path d="M0 '+(235+i*2)+' C220 '+(240-i*10)+' 360 '+(50+i*8)+' 690 '+(i*4-60)+'"/>').join('')
  const topLine='<button class="showeye" aria-label="'+(masked?'显示数字':'隐藏数字')+'" onclick="masked=!masked;render()">'+icon(masked?'blind':'eye')+'</button>'
  const asof='<label class="asof"><span>截至 '+esc(date.replace(/-/g,'.'))+'</span>'+icon('next')+'<input type="date" aria-label="截止日期" min="2000-01-01" max="'+currentDay()+'" value="'+date+'" onclick="try{this.showPicker()}catch{}"></label>'
  const back='<div class="bar backrow">'+btn('返回总览','showAccount(-1)','compact')+'<div class="sub">'+(online?'联网账本':local?'本机账本':'示例账本')+' · 本卡明细</div></div>'
  const bg='<svg aria-hidden="true" class="waves" viewBox="0 0 680 210" preserveAspectRatio="none" fill="none" stroke="#e7c17b" stroke-opacity=".28" stroke-width=".8">'+wave+'</svg>'
  const heading=home?'全账净结存':displayName(account)
  const value=grams(home?sum:b[account])
  const detailLine=home?'<div class="row wrap breakdown"><small>存料 '+grams(sum+owe)+' 克</small><span class="rule"></span><small>欠料 '+grams(owe)+' 克</small></div>':'<small>本卡结存 · '+(b[account]<0?'我方欠料':b[account]===0?'结清':'存料')+'</small>'
  const stamp='<div class="bar mainlabel"><span class="row"><span>'+heading+'</span>'+topLine+'</span>'+asof+'</div>'
  $('top').innerHTML=(home?'':back)+'<section class="hero">'+bg+'<div class="grow">'+stamp+'<div class="big '+(value.length>12?'huge':value.length>9?'long':'')+'">'+value+'<i>克</i></div>'+detailLine+'</div>'+valuation(home?sum+owe:b[account])+'</section>'+actionPanel(pending)+(home?'<div id="cardGroup"></div>':'')
  const cutoff=$('top').querySelector('.asof input')
  cutoff.onchange=()=>{
    if(cutoff.value&&cutoff.validity.valid){date=cutoff.value;render()}
    else cutoff.value=date
  }
  mountDateFields($('top'))
  if(home)drawCards(b)
  $('pendingTask').innerHTML=home&&pending?btn('待补凭证 '+pending+' 笔 ›','due()','plain compact task-link'):''
  list()
}
function actionPanel(pending){
  const home=account<0
  let bar=''
  if(canPost()&&vendorIds().length){
    const actions=[['记采购','buy','create(0,account,true)'],['记销售','sell','create(5,account,true)'],
      ['提金','pickup','pickupMenu(this)'],['记转存','move','create(1,account,true)'],
      ['账外存入','deposit','create(2,account,true)'],['自用','shop','create(6,account,true)'],
      ['兑换','swap','create(4,account,true)'],['更多','more','extraActions(this)']]
    bar='<div class="actions">'+actions.map(([txt,img,act])=>btn(icon(img)+txt,act,'mid')).join('')+'</div>'
  }
  if(home)return bar+salesPanel()
  if(!activeVendor(account))return '<div class="notice">已停用 · 结存仍计入全账'+btn('恢复存料卡','restoreVendor(account)','action')+'</div>'+btn('查看对账单','statement()','action')
  const labels=directory.links[account].map(i=>'<span class="tag">'+esc(directory.labels[i])+'</span>').join('')
  return bar+'<div class="grid">'+btn('本卡对账','statement()','action'+(isParty(account)?'':' full'))+
    (isParty(account)?btn('买卖往来','partyDetail(account)','action'):'')+'</div>'+'<div class="bar wrap tagline"><div class="row wrap grow">'+labels+btn(icon('label')+' 编辑存料卡','editLabels(account)','compact edit-vendor')+'</div>'+(pending?btn('待补凭证 '+pending+' 笔','due()','compact pending'):'')+'</div>'
}
function bookingMenu(anchor,title,choices,context='',note=''){
  const items=choices.map(([label])=>label)
  const fallback=()=>{
    pop(title,(context?'<div class="summary">'+esc(context)+'</div>':'')+
      items.map(item=>'<button type="button" class="action">'+esc(item)+'</button>').join('')+
      (note?'<p class="note">'+esc(note)+'</p>':''))
    dlg.querySelectorAll('.action').forEach((button,i)=>button.onclick=choices[i][1])
  }
  return nativeMenu(anchor,{title:context||title,items},i=>choices[i][1](),fallback)
}
function pickupMenu(anchor){
  if(!canPost())return
  const choices=[]
  if(account<0?vendorIds().some(isParty):isParty(account)){
    choices.push(['提回本店 · 总量不变',()=>create(TO_SHOP,account,true)])
  }
  choices.push(
    ['转存他处或送加工暂存',()=>create(1,account,true)],
    ['直接销售 · 登记应收',()=>create(5,account,true)],
    ['加工或自用 · 只扣耗料',()=>create(6,account,true)],
    ['转到账外 · 减少总量',()=>create(3,account,true)])
  return bookingMenu(anchor,'提金去向',choices)
}
function extraActions(anchor){
  if(!canPost())return
  const home=account<0
  const choices=[['账外取出 · 减少总量',()=>create(3,account,true)]]
  if(home)choices.unshift(['记一笔 · 全部类型',()=>create()])
  else choices.push(['对账 · 按日期核对',()=>statement()],['编辑存料卡',()=>editLabels(account)],
    ['直送采购 · 卖方未挂账',()=>create(DIRECT)])
  const title=home?'更多记账方式':'更多操作'
  const context=home?'':acc[account]+' · 结存 '+grams(balances(date)[account])+' 克'
  return bookingMenu(anchor,title,choices,context,home?'提回店里请用「提金 → 提回本店」。':'直送采购选实际卖方，库存只增加到收料卡，无需另记转存。')
}
function statement(){
  const start=data.filter(r=>diff(r,account)).map(r=>r.d).filter(d=>d<=date).sort()[0]||date
  pop('本卡对账','<h3>'+displayName(account)+'</h3><div class="grid block">'+field('since','起始日','date','value="'+start+'"')+field('until','截止日','date','value="'+date+'"')+'</div><div id="results"></div>',btn('返回本卡','dlg.close()','primary grow'))
  function summary(){
    const lo=val('since'),hi=val('until')
    if(!lo||!hi||lo>hi)return $('results').textContent='请核对日期范围。'
    let v=opening[account],inc=0,dec=0
    const rows=ordered(hi).filter(r=>!r.voided&&diff(r,account))
    for(const r of rows)if(r.d<lo)v+=diff(r,account)
    const initial=v
    const lines=[acc[account]+' · '+lo+' 至 '+hi,'期初 '+g(initial)+' 克']
    const cells=rows.filter(r=>r.d>=lo).map(r=>{
      const w=diff(r,account);v+=w;if(w<0)dec-=w;else inc+=w
      lines.push(r.d+' '+(r.t===1?(w>0?'转入':'转出'):kinds[r.t])+' '+signed(w)+' 克 · 结存 '+g(v)+' 克')
      return '<button class="statement-line" onclick="detail('+r.i+')"><span class="bar">'+rowTitle(r)+'<b>'+signed(w)+' 克</b></span><small>'+r.d+' · '+esc(r.id)+' · 结存 '+grams(v)+' 克</small>'+purchaseInfo(r)+'</button>'
    }).join('')
    lines.push('本期增加 '+g(inc)+' 克，减少 '+g(dec)+' 克','期末 '+g(v)+' 克')
    const check=masked?'':'<div class="block">'+field('reported','对方报的期末克重（我方欠料填负数）','text','placeholder="选填，最多 3 位小数"')+'<div id="difference" role="status"></div><details class="note"><summary>预览并复制克重对账单</summary><textarea id="statementText" readonly rows="6"></textarea>'+btn('复制对账单','','action')+'</details></div>'
    $('results').innerHTML='<div class="summary">'+kv('期初',grams(initial)+' 克')+kv('本期增加',grams(inc)+' 克')+kv('本期减少',grams(dec)+' 克')+kv('期末',grams(v)+' 克')+'</div>'+check+cells
    if(masked)return
    const sheet=$('statementText')
    sheet.value=lines.join('\n')
    sheet.nextElementSibling.onclick=async e=>{
      const button=e.currentTarget
      try{await navigator.clipboard.writeText(sheet.value);button.textContent='已复制'}
      catch{sheet.focus();sheet.select();button.textContent='已选中，请手动复制'}
    }
    $('reported').oninput=()=>{
      const text=val('reported'),amount=Number(text),gap=v-Math.round(amount*1000)
      $('difference').textContent=!text?'':!/^-?\d+(?:\.\d{1,3})?$/.test(text)||!Number.isSafeInteger(gap)?'请核对克重':
        gap===0?'双方一致':'本账比对方'+(gap>0?'多 ':'少 ')+g(Math.abs(gap))+' 克'
    }
  }
  $('since').onchange=$('until').onchange=summary;summary()
}
const ordered=d=>data.filter(r=>r.d<=d).sort((a,b)=>a.d.localeCompare(b.d)||a.i-b.i)
function rowTitle(r){
  if(account<0)return subject(r)
  if(r.t===1)return r.b===account?'转入自'+displayName(r.a):'转出至'+displayName(r.b)
  if(r.t===0&&r.a!==r.b)return (r.direct?'直送采购':'采购')+' · 来自'+displayName(r.a)
  if(r.t===5)return '销售给'+displayName(buyerOf(r))
  if(r.t===6)return '自用 · '+esc(r.note)
  return r.t===4?'兑换 · '+esc(r.note||'换首饰'):kinds[r.t]
}
const signed=n=>masked?'••••':(n>0?'+':'')+g(n)
function list(visible=100){
  if(!Number.isInteger(visible))visible=100
  const home=account<0,term=$('q').value.trim().toLowerCase()
  $('history').hidden=home&&!data.length&&!vendorIds().length
  $('listname').textContent=home?'全账流水':'本卡流水'
  $('exportHistory').hidden=!home
  const types=['全部','销售','自用','采购','转存','兑换','存入','取出','待补凭证','已作废']
  $('filters').innerHTML=types.map(k=>'<button aria-pressed="'+(filter===k)+'" class="'+(filter===k?'on':'')+'" onclick="filter=this.textContent;list()">'+k+'</button>').join('')
  mountChoice($('filters'),'流水筛选',types,types.indexOf(filter),i=>{filter=types[i];list()})
  let running=opening[account]||0
  const arr=[]
  for(const r of ordered(date)){
    if(!home&&r.b!==account&&!(r.t===1&&r.a===account))continue
    if(!home)running+=diff(r,account)
    if(filter!=='全部'&&!(filter==='待补凭证'?missing(r):filter==='已作废'?r.voided:kinds[r.t]===filter&&!r.voided))continue
    if(![r.id,acc[r.a],acc[r.b],r.t===5?acc[buyerOf(r)]:'',r.material,r.note,r.t===4?'消费 兑换':kinds[r.t]].join(' ').toLowerCase().includes(term))continue
    arr.push([r,running])
  }
  $('count').textContent=arr.length+' 笔'
  if(local&&!data.length){
    const first=vendorIds().length&&canPost()?'<div class="mid wrap">'+btn('设置期初','startBalance()')+btn('记第一笔','create()','primary')+'</div>':''
    $('rows').innerHTML='<div class="none"><h3>'+(online?'联网':'本机')+'账本暂无流水</h3>'+first+'</div>';return
  }
  const header='<div class="entry head"><span>业务日期</span><span>往来方 / 单号</span><span class="right">重量（克）</span><span class="center">业务</span><span class="right">凭证</span><span></span></div>'
  const shown=online?arr.reverse().slice(0,visible):arr.reverse()
  $('rows').innerHTML=header+shown.map(([r,after])=>{
    const w=home?(r.t===1?0:r.t>=3?-r.w:r.w):diff(r,account)
    const kind=r.t===1&&!home?(r.b===account?'转入':'转出'):kinds[r.t]
    const value=r.voided||!w?grams(r.w):signed(w)
    return '<button class="entry '+(r.voided?'bad':'')+'" onclick="detail('+r.i+')"><span>'+r.d+'<small class="mobile"> · '+kind+'</small></span><span><b>'+rowTitle(r)+'</b>'+purchaseInfo(r)+'<small>'+r.id+'</small></span><span class="num '+(w>0?'positive':w<0?'neg':'gray')+'">'+value+(!home&&!r.voided?'<small class="after">结存 '+grams(after)+'</small>':'')+'</span><span class="center desktop"><span class="tag">'+kind+'</span></span><span class="right">'+mark(r)+'</span><span class="desktop gray">'+icon('next')+'</span></button>'
  }).join('')+(!arr.length?'<div class="none">'+(filter==='待补凭证'&&!term?'当前范围没有待补凭证':'当前范围没有匹配的流水')+'<br>'+btn('清除流水筛选','allRows()','plain')+'</div>':'')
  if(shown.length<arr.length)$('rows').insertAdjacentHTML('beforeend',btn('显示更多流水','list('+(visible+100)+')','action'))
}
function guide(){
  pop('使用说明','<div class="summary"><h3>买卖看往来方，库存看存料卡</h3>每家公司或个人建一次档案，就能向对方买料、卖料。身份类型可后补。</div>'+
    '<div class="block"><h3>采购与回收</h3>金料拿回店内，先建「本店库存」。记采购时选入库卡和卖方。留在卖方处时可选其存料卡，直接送到另一处则选实际收料卡。只记一单。已付款可分次登记。</div>'+
    '<div class="block"><h3>提金去向</h3>提回本店或送加工暂存只记一笔转存，总量不变。直接交给买家只记销售。加工耗料按实际消耗记自用。只有离开本账且未另记扣料的黄金才选「转到账外」。</div>'+
    '<div class="block"><h3>销售与自用</h3>记销售时选扣料卡和买方，保存后按实际到账登记收款。在「往来方」里查看双方的买卖和待收待付。店内消耗点「自用」。无需重复记取出。</div>'+
    '<div class="block"><h3>存料与对账</h3>公司或个人代为保管金料，可在往来明细点「编辑档案」开通存料卡。首页长按存料卡拖动，松手自动保存。也可点「排序」置顶或恢复默认，点「保存顺序」生效。变更存放位置用转存，两张卡只记一单。卡内「本卡对账」核对克重，「买卖往来」核对货款。停用后保留结存和旧单。</div>'+
    (online?'':'<div class="notice">示例数据刷新复原。本机账本请定期备份到设备外。上传、恢复均需主动操作。</div>'),btn('知道了','dlg.close()','primary grow'))
}
