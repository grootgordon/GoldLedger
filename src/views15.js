Object.assign(shapes,{
 eye:'M1.5 12Q12-4 22.5 12Q12 28 1.5 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
 blind:'m3 3 18 18M2 12Q5 7 7 7M10 5Q17 4 22 12l-3 4M2 12q6 10 14 6',
 tune:'M3 7h5m4 0h9m-18 10h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
 label:'M3 3h9l10 10-9 9L3 12ZM9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
 buy:'M3 9h18v12H3zM8 9V7a4 4 0 0 1 8 0v2m-7 6h6m-3-3v6',
 move:'M3 7h17l-4-4M21 17H4l4 4',
 swap:'m2 9 5-6h10l5 6-10 12L2 9h20M12 3 8 9l4 12 4-12-4-6',
 more:'M5 12h.2M12 12h.2M19 12h.2'
})
const titleCase=t=>esc(t)
const grams=n=>masked?'••••':g(n)
const canAttach=(r,j)=>!!r&&!r.voided&&(j===-1||!!r.pays[j])
const canPost=()=>account<0||activeVendor(account)
const currentDay=()=>local?today():'2026-12-24'
let oldView=null
function balances(day){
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
    if(!acc[i])return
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
  return displayName(r.b)+' · '+(r.t===4?esc(r.note||'兑换'):kinds[r.t])
}
function render(){
  const home=account===-1
  $('realMode').setAttribute('aria-pressed',String(local));$('demoMode').setAttribute('aria-pressed',String(!local))
  $('backup').hidden=!local
  $('bookToggle').hidden=!demoEnabled
  $('hint').textContent=local?'离线记账，请定期备份。':'示例刷新复原，保存请用本机账本。'
  $('footnote').textContent=local?'清除数据或换机前请导出备份。':'示例数据刷新后重置。需保存请切换到本机账本，请勿上传真实回单。'
  $('bookBar').hidden=!demoEnabled
  const b=balances(date),sum=b.reduce((v,n)=>v+n,0),owe=b.reduce((v,n)=>v-Math.min(n,0),0)
  const pending=remindEvidence&&data.filter(r=>r.d<=date&&missing(r)&&(home||r.b===account||r.t===1&&r.a===account)).length
  const wave=Array.from({length:26},(_,i)=>'<path d="M0 '+(235+i*2)+' C220 '+(240-i*10)+' 360 '+(50+i*8)+' 690 '+(i*4-60)+'"/>').join('')
  const topLine='<button class="showeye" aria-label="'+(masked?'显示数字':'隐藏数字')+'" onclick="masked=!masked;render()">'+icon(masked?'blind':'eye')+'</button>'
  const asof='<label class="asof"><span>截至 '+esc(date.replaceAll('-','.'))+'</span>'+icon('next')+'<input type="date" aria-label="截止日期" min="2000-01-01" max="'+currentDay()+'" value="'+date+'" onclick="try{this.showPicker()}catch{}"></label>'
  const back='<div class="bar backrow">'+btn('返回总览','showAccount(-1)','compact')+'<div class="sub">'+(local?'本机账本':'示例账本')+' · 本卡明细</div></div>'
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
    const actions=[['记采购','buy','create(0,account,true)'],['记转存','move','create(1,account,true)'],
      ['兑换','swap','create(4,account,true)'],['更多','more','extraActions()']]
    bar='<div class="actions">'+actions.map(([txt,img,act])=>btn(icon(img)+txt,act,'mid')).join('')+'</div>'
  }
  if(home)return bar
  if(!activeVendor(account))return '<div class="notice">已停用 · 结存仍计入全账'+btn('恢复供应商','restoreVendor(account)','action')+'</div>'+btn('查看对账单','statement()','action')
  const labels=directory.links[account].map(i=>'<span class="tag">'+esc(directory.labels[i])+'</span>').join('')
  return bar+btn('本卡对账','statement()','action')+'<div class="bar wrap tagline"><div class="row wrap grow">'+labels+btn(icon('label')+' 编辑供应商','editLabels(account)','compact edit-vendor')+'</div>'+(pending?btn('待补凭证 '+pending+' 笔','due()','compact pending'):'')+'</div>'
}
function extraActions(){
  if(!canPost())return
  if(account<0)return pop('更多记账方式',
    btn('存入 · 账外黄金','create(2,-1,true)','action')+
    btn('取出 · 提走实物','create(3,-1,true)','action')+
    btn('记一笔 · 全部类型','create()','action'))
  pop('更多操作','<div class="summary"><h3>'+displayName(account)+'</h3>本卡结存 '+grams(balances(date)[account])+' 克</div>'+
    btn('存入 · 账外黄金','create(2)','action')+btn('取出 · 提走实物','create(3)','action')+
    btn('对账 · 按日期核对','statement()','action')+btn('编辑供应商','editLabels(account)','action')+
    btn('直送采购 · 卖方未挂账','create(5)','action')+'<p class="note">仅当卖方没有记存料、由本家直接收料时使用直送采购。</p>')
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
  if(r.t===0&&r.a!==r.b)return (r.direct?'直送采购':'历史异地入账')+' · 来自'+displayName(r.a)
  return r.t===4?'兑换 · '+esc(r.note||'换首饰'):kinds[r.t]
}
const signed=n=>masked?'••••':(n>0?'+':'')+g(n)
function list(){
  const home=account<0,term=$('q').value.trim().toLowerCase()
  $('history').hidden=home&&!data.length&&!vendorIds().length
  $('listname').textContent=home?'全账流水':'本卡流水'
  $('filters').innerHTML=['全部','待补凭证',...kinds,'已作废'].map(k=>'<button class="'+(filter===k?'on':'')+'" onclick="filter=this.textContent;list()">'+k+'</button>').join('')
  let running=opening[account]||0
  const arr=[]
  for(const r of ordered(date)){
    if(!home&&r.b!==account&&!(r.t===1&&r.a===account))continue
    if(!home)running+=diff(r,account)
    if(filter!=='全部'&&!(filter==='待补凭证'?missing(r):filter==='已作废'?r.voided:kinds[r.t]===filter&&!r.voided))continue
    if(![r.id,acc[r.a],acc[r.b],r.material,r.note,r.t===4?'消费 兑换':kinds[r.t]].join(' ').toLowerCase().includes(term))continue
    arr.push([r,running])
  }
  $('count').textContent=arr.length+' 笔'
  if(local&&!data.length){
    const first=vendorIds().length&&canPost()?'<div class="mid wrap">'+btn('设置期初','startBalance()')+btn('记第一笔','create()','primary')+'</div>':''
    $('rows').innerHTML='<div class="none"><h3>本机账本暂无流水</h3>'+first+'</div>';return
  }
  const header='<div class="entry head"><span>业务日期</span><span>往来方 / 单号</span><span class="right">重量（克）</span><span class="center">业务</span><span class="right">凭证</span><span></span></div>'
  $('rows').innerHTML=header+arr.reverse().map(([r,after])=>{
    const w=home?(r.t===1?0:r.t>=3?-r.w:r.w):diff(r,account)
    const kind=r.t===1&&!home?(r.b===account?'转入':'转出'):kinds[r.t]
    const value=r.voided||!w?grams(r.w):signed(w)
    return '<button class="entry '+(r.voided?'bad':'')+'" onclick="detail('+r.i+')"><span>'+r.d+'<small class="mobile"> · '+kind+'</small></span><span><b>'+rowTitle(r)+'</b>'+purchaseInfo(r)+'<small>'+r.id+'</small></span><span class="num '+(w>0?'positive':w<0?'neg':'gray')+'">'+value+(!home&&!r.voided?'<small class="after">结存 '+grams(after)+'</small>':'')+'</span><span class="center desktop"><span class="tag">'+kind+'</span></span><span class="right">'+mark(r)+'</span><span class="desktop gray">'+icon('next')+'</span></button>'
  }).join('')+(!arr.length?'<div class="none">'+(filter==='待补凭证'&&!term?'当前范围没有待补凭证':'当前范围没有匹配的流水')+'<br>'+btn('清除流水筛选','allRows()','plain')+'</div>':'')
}
function guide(){
  pop('使用说明','<div class="summary"><b style="font-size:18px">每家供应商各有一份结存</b><p>卡片里的采购、转存、兑换都记在同一份流水里。</p></div><div class="block"><h3>管理供应商</h3>老板可在供应商卡片中点「编辑供应商」改名、改标签或删除。已有期初或流水的供应商可停用，仍计入全账。点首页「已停用」可恢复。<br>在总览点「筛选」，可同时勾选几个标签。卡片上方单列筛选小计，全账净结存和全账流水不受影响。进卡后点「编辑供应商」新建或勾选，标签不会限制转存。</div><div class="block"><h3>买料后再转存</h3>首页点「记采购」，选供应商，填克重和单价，总金额自动算好。保存后点「转存这笔黄金」，选要转到哪家，克重可改。也可从首页点「记转存」。两家共用一个单号。只在卖方从未挂账时，才在收料卡的「更多」里用直送采购。</div><div class="block"><h3>凭证跟着原单走</h3>在采购单下添加打款记录和对应的回单。转存时从任意一方补业务图片即可，不重复记存入。仅登记流水，不实际付款或调料。</div><div class="notice">示例数据刷新复原。要保留自己的记录，请选「本机账本」。仅保存在本机中。卸载或换机前请先在账本管理中备份。标签和回单不会自动同步给别人。</div>',btn('知道了','dlg.close()','primary grow'))
}
