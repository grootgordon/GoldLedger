// Classify by identity. Buy and sell are directions of a transaction.
function profileField(selected='未分类',allowLocal=false,localOnly=false,id='profileType'){
  const types=localOnly?['本店']:['未分类','公司','个人',...(allowLocal?['本店']:[])]
  return '<label class="full profile-field">'+(allowLocal||localOnly?'存料方类型':'往来方类型')+'<select id="'+id+'">'+
    types.map(t=>'<option value="'+t+'" '+(selected===t?'selected':'')+'>'+t+(t==='本店'?' · 仅存料':'')+'</option>').join('')+'</select></label>'
}
const cashText=n=>masked?'••••':money(n)
const collected=(r,day)=>r.pays.reduce((n,p)=>n+(p.time.slice(0,10)<=day?p.amount:0),0)
const partyIds=()=>acc.flatMap((_,i)=>isParty(i)?[i]:[])
const partyType=i=>directory.profiles[i].type
function tradeSummary(day){
  const empty=()=>({count:0,weight:0,total:0,paid:0,due:0,unknown:0,excess:0})
  const blank=()=>({buy:empty(),sell:empty(),rows:[]})
  const all=blank(),parties=new Map()
  for(const r of data){
    if(r.voided||r.d>day||![0,5].includes(r.t))continue
    const i=tradeParty(r),side=r.t===0?'buy':'sell',paid=collected(r,day)
    if(!parties.has(i))parties.set(i,blank())
    const party=parties.get(i)
    party.rows.push(r)
    for(const s of [all[side],party[side]]){
      s.count++;s.weight+=r.w;s.paid+=paid
      if(r.total==null){s.unknown++;continue}
      s.total+=r.total
      s.due+=Math.max(0,r.total-paid)
      s.excess+=Math.max(0,paid-r.total)
    }
  }
  return {all,forParty:i=>parties.get(i)||blank()}
}
function salesPanel(){
  const {buy,sell}=tradeSummary(date).all
  return '<div class="business">'+btn('<span>往来方 · '+partyIds().length+' 个</span><small>待收 '+cashText(sell.due)+'</small><small>待付 '+cashText(buy.due)+(buy.unknown?' *':'')+'</small>'+icon('next'),'partyList()','business-link')+
    btn('<span>进销存汇总</span><small>买入 '+grams(buy.weight)+' 克</small><small>卖出 '+grams(sell.weight)+' 克</small>'+icon('next'),'stockReport()','business-link')+'</div>'+
    (buy.unknown?'<small class="unpriced">* 有采购未填总额，未计入待付。</small>':'')
}
function tradeNote(s){
  const notes=[]
  if(s.unknown)notes.push(s.unknown+' 笔采购未填总额，未计入采购额和待付。')
  if(s.excess)notes.push('采购多付 '+cashText(s.excess)+'，未抵扣其他单据。')
  return notes.length?'<p class="note">'+notes.join('')+'</p>':''
}
function stockReport(singleDay=false){
  let start=date
  if(!singleDay)for(const r of data){
    if(r.d<start)start=r.d
    for(const p of r.pays){
      const day=p.time.slice(0,10)
      if(/^\d{4}-\d{2}-\d{2}$/.test(day)&&day<start)start=day
    }
  }
  pop('进销存汇总',btn(singleDay?'查看累计汇总':'核对单日 · '+date,singleDay?'stockReport()':'stockReport(true)','action')+
    '<div class="grid">'+field('reportFrom','起始日','date','required value="'+start+'" max="'+currentDay()+'"')+
    field('reportTo','截止日','date','required value="'+date+'" max="'+currentDay()+'"')+'</div><div id="report"></div>',btn('完成','dlg.close()','primary grow'))
  function draw(){
    const lo=val('reportFrom'),hi=val('reportTo')
    if(!lo||!hi||lo>hi||hi>currentDay())return $('report').textContent='请核对日期范围。'
    let initial=opening.reduce((s,v)=>s+v,0)
    const weights=kinds.map(()=>0),totals={0:0,5:0},paid={0:0,5:0}
    const {buy,sell}=tradeSummary(hi).all,daily=lo===hi
    const movements=new Map(),payments=[]
    for(const r of data){
      if(r.voided)continue
      // A deposit can precede the purchase. Cash follows its own date.
      for(const p of r.pays){
        const day=p.time.slice(0,10)
        if(day<lo||day>hi)continue
        paid[r.t]+=p.amount
        if(daily)payments.push({r,p})
      }
      if(r.d>hi)continue
      if(r.d<lo){
        if(r.t!==1)initial+=diff(r,r.b)
      }else{
        weights[r.t]+=r.w
        if(r.t===0||r.t===5)totals[r.t]+=r.total??0
        if(daily)for(const i of r.t===1?[r.a,r.b]:[r.b]){
          movements.set(i,(movements.get(i)||0)+diff(r,i))
        }
      }
    }
    const cards=balances(hi),end=cards.reduce((s,v)=>s+v,0)
    $('report').innerHTML=(daily?dayCheck(payments,paid,movements,cards):'')+
      '<div class="block"><h3>全账克重</h3>'+kv('期初净结存',grams(initial)+' 克')+
      [0,2,5,6,4,3].map(t=>kv(kinds[t],signed((t>=3?-1:1)*weights[t])+' 克')).join('')+
      kv('转存（净变化为零）',grams(weights[1])+' 克')+'</div><div class="summary">'+kv('期末净结存',grams(end)+' 克')+'</div>'+
      '<div class="block"><h3>采购货款</h3>'+kv('本期采购额',cashText(totals[0]))+kv('本期实付',cashText(paid[0]))+kv('期末待付',cashText(buy.due))+tradeNote(buy)+'</div>'+
      '<div class="block"><h3>销售货款</h3>'+kv('本期销售额',cashText(totals[5]))+kv('本期实收',cashText(paid[5]))+kv('期末待收',cashText(sell.due))+
      '<p class="note">收付款按发生日期汇总。期末待收和待付含以前未结清的货款，分别列示。作废单不计入。</p></div>'
    if(daily&&!masked)for(const t of [5,0]){
      $('actual'+t).oninput=()=>compareCash(t,paid[t])
    }
  }
  $('reportFrom').onchange=$('reportTo').onchange=draw;draw()
}
function dayCheck(payments,paid,movements,cards){
  const lines=payments.sort((a,b)=>a.p.time.localeCompare(b.p.time)).map(({r,p})=>{
    const method=r.t===5?p.to:p.method||'银行转账'
    return btn('<span class="bar wrap">'+esc(p.time.slice(11,16))+' · '+displayName(tradeParty(r))+
      '<strong>'+(r.t===5?'收 ':'付 ')+cashText(p.amount)+'</strong></span><small>'+esc(method)+' · '+esc(r.id)+'</small>',
      'detail('+r.i+')','statement-line')
  })
  const stock=cards.map((end,i)=>isStock(i)&&(end||movements.has(i))?
    kv(acc[i]+(activeVendor(i)?'':'（已停用）'),grams(end)+' 克 · 变动 '+signed(movements.get(i)||0)+' 克'):'').join('')
  return '<div class="block"><h3>单日收付核对</h3><p class="note">含跨日收付和预付款，作废单不计入。请按全部渠道分别核对。核对数字仅供比较，关闭或改日期后清空。</p>'+
    [5,0].map(t=>{
      const direction=t===5?'收':'付'
      return kv('账上实'+direction,cashText(paid[t]))+(masked?'':field('actual'+t,'实际'+direction+'款合计（元）','text',
        'inputmode="decimal" autocomplete="off" placeholder="选填" aria-describedby="gap'+t+'"')+
        '<div role="status" class="note" id="gap'+t+'"></div>')
    }).join('')+'</div>'+
    '<details class="block"><summary>收付款明细 · '+lines.length+' 笔</summary>'+(lines.join('')||'当日没有收付款')+'</details>'+
    '<div class="block"><h3>各卡期末与当日变动（克）</h3>'+(stock||'当日无结存和变动')+'</div>'
}
function compareCash(t,booked){
  const text=val('actual'+t)
  const [units,cents='']=text.split('.')
  const amount=Number(units)*100+Number(cents.padEnd(2,'0'))
  const gap=booked-amount
  $('gap'+t).textContent=!text?'':!/^\d+(?:\.\d{1,2})?$/.test(text)||!Number.isSafeInteger(amount)?'请填非负金额，最多两位小数。':
    gap===0?'金额一致':'账上比实际'+(gap>0?'多 ':'少 ')+money(Math.abs(gap))
}
function partyMatches(i,q){
  if(!q)return true
  const k=pinyinOf(acc[i])
  return [acc[i].toLowerCase().replace(/\s/g,''),k.full,k.initial].some(x=>x.includes(q))
}
function partyList(){
  const {all,forParty}=tradeSummary(date)
  pop('往来方','<div class="summary"><h3>截至 '+date+'</h3>'+kv('待收货款',cashText(all.sell.due))+kv('待付货款',cashText(all.buy.due))+tradeNote(all.buy)+'</div>'+
    btn('选择往来方导出流水','exportJournal(null,true)','action')+
    '<div class="bar block"><input class="grow" type="search" id="partyQuery" placeholder="名称、拼音或首字母" aria-label="查找往来方"><select id="partyFilter" class="compact" aria-label="筛选往来方">'+
    ['全部','公司','个人','未分类','有买有卖','待收款','待付款','未定价','已停用'].map(t=>'<option>'+t+'</option>').join('')+'</select></div><div id="partyRows"></div>',
    btn('返回','dlg.close()')+btn('＋ 新增往来方','editParty()','primary grow'))
  function draw(){
    const term=val('partyQuery').toLowerCase().replace(/\s/g,''),mode=val('partyFilter')
    $('partyRows').innerHTML=partyIds().map(i=>{
      const {buy,sell}=forParty(i)
      if(!partyMatches(i,term))return ''
      const matches={'全部':true,[partyType(i)]:true,'有买有卖':buy.count&&sell.count,'待收款':sell.due,'待付款':buy.due,'未定价':buy.unknown,'已停用':!activeParty(i)}
      if(!matches[mode])return ''
      const stats=[buy.count?'买入 '+grams(buy.weight)+' 克':'',sell.count?'卖出 '+grams(sell.weight)+' 克':''].filter(Boolean)
      const pending=[sell.due?'待收 '+cashText(sell.due):'',buy.due?'待付 '+cashText(buy.due):'',buy.unknown?'采购未定价':''].filter(Boolean)
      return '<button class="statement-line" onclick="partyDetail('+i+')"><span class="bar"><strong>'+displayName(i)+(activeParty(i)?'':' · 已停用')+'</strong><span class="tag">'+partyType(i)+'</span></span><small>'+ (stats.join(' · ')||'暂无买卖')+'</small>'+
        (pending.length?'<div class="warn">'+pending.join(' · ')+'</div>':'')+'</button>'
    }).join('')||'<p class="none">没有匹配的往来方。公司和个人都可以买料或卖料。</p>'
  }
  $('partyFilter').onchange=$('partyQuery').oninput=draw;draw()
}
function tradeBlock(s,buy){
  return '<div class="block"><h3>'+(buy?'向对方买入':'卖给对方')+' · '+s.count+' 笔</h3>'+
    kv(buy?'买入克重':'卖出克重',grams(s.weight)+' 克')+kv(buy?'采购额':'销售额',cashText(s.total))+
    kv(buy?'已付':'已收',cashText(s.paid))+kv(buy?'待付':'待收',cashText(s.due))+tradeNote(s)+'</div>'
}
function partyDetail(i){
  if(!isParty(i))return
  const {buy,sell,rows}=tradeSummary(date).forParty(i),active=activeParty(i)
  const lines=rows.sort((a,b)=>b.d.localeCompare(a.d)||b.i-a.i).map(r=>{
    const due=r.total==null?null:r.total-collected(r,date)
    const status=due==null?'未定价':due<0?'多付 '+cashText(-due):!due?'已结清':(r.t===0?'待付 ':'待收 ')+cashText(due)
    return '<button class="statement-line" onclick="detail('+r.i+')"><span class="bar wrap">'+r.d+' · '+(r.t===0?'买入':'卖出')+' '+grams(r.w)+' 克<strong>'+status+'</strong></span><small>'+r.id+' · '+displayName(r.b)+' · '+(r.total==null?'总额未填':cashText(r.total))+'</small></button>'
  }).join('')
  pop('往来明细','<div class="summary"><h2>'+displayName(i)+'</h2><small>'+partyType(i)+' · 截至 '+date+'</small>'+
    kv('待收',cashText(sell.due))+kv('待付',cashText(buy.due))+
    (isStock(i)?kv('存料卡结存',grams(balances(date)[i])+' 克'):'')+'</div>'+
    (active?'<div class="grid">'+btn('向对方买料','create(0,-1,true,0,'+i+')','action primary')+btn('卖料给对方','create(5,-1,true,0,'+i+')','action')+'</div>':'<p class="notice">已停用，仍可登记旧单收付款。</p>')+
    (active?btn('编辑档案','editParty('+i+')','plain compact'):'')+btn(active?'停用往来方':'恢复往来方','confirmPartyStatus('+i+')','plain compact')+
    (canLinkLegacy(i)?btn('关联原供应商档案','linkLegacyForm('+i+')','action'):'')+
    (isStock(i)?btn('查看存料卡','dlg.close();showAccount('+i+')','action'):'')+
    tradeBlock(buy,true)+tradeBlock(sell,false)+'<div class="block"><h3>买卖流水</h3>'+ (lines||'暂无买卖')+'</div>',
    btn('返回往来方','partyList()')+btn('导出该方流水','exportJournal('+i+')','primary grow'))
}
// Only a detached legacy customer with no post-upgrade references can be linked.
// The map redirects old sales, keeping every transaction and original stock ID intact.
function canLinkLegacy(i){
  return activeParty(i)&&!isStock(i)&&directory.legacyBuyers.includes(i)&&
    vendorIds().some(j=>activeParty(j)&&!directory.legacyBuyers.includes(j))&&
    !data.some(r=>r.a===i||r.b===i||r.buyer===i)
}
function linkLegacyForm(i){
  if(!canLinkLegacy(i))return
  const targets=vendorIds().filter(j=>activeParty(j)&&!directory.legacyBuyers.includes(j))
  formOpen('关联旧档案','<div class="summary full"><h3>'+displayName(i)+'</h3>仅在旧客户和下方的存料方确为同一人或公司时关联。</div>'+
    '<label class="full">保留的往来方<select id="linkTarget" required><option value="">选择存料方</option>'+
    targets.map(j=>'<option value="'+j+'">'+displayName(j)+'</option>').join('')+'</select></label>'+
    '<p class="notice full">原客户的全部历史销售和收款将归到所选往来方名下，原客户档案不再单列。保留所选档案的名称和分类。库存、单号和凭证不变。此操作无法撤销，建议先备份。</p>'+
    '<label class="accept full"><input required type="checkbox">我已核对双方身份，确认关联。</label>',async()=>{
      const target=num('linkTarget')
      if(!canLinkLegacy(i)||!targets.includes(target))return fail('请核对关联档案。')
      const next=structuredClone(directory)
      next.legacyBuyers[next.legacyBuyers.indexOf(i)]=target
      next.names[i]=null;next.profiles[i]=null;next.links[i]=[]
      if(await storeDirectory(next,'关联旧客户 '+acc[i]+' → '+acc[target])){render();partyDetail(target)}
    },'partyDetail('+i+')','确认关联')
}
function partyError(name,i){
  if(!name||name.length>48)return '请填写 1 至 48 个字符的名称。'
  if(acc.some((n,j)=>n&&j!==i&&normalized(n)===normalized(name)))return '已有同名档案，请选择已有往来方、恢复停用档案或用不同简称。'
  return ''
}
async function storeParty(name,type,stock=false,i=-1){
  const next=structuredClone(directory),fresh=i===-1
  if(fresh){i=next.names.length;next.links.push([])}
  next.names[i]=name
  next.profiles[i]={type,stock:stock||isStock(i)}
  return storeDirectory(next,(fresh?'新增往来方 ':'编辑往来方 ')+name+' · '+type)
}
function editParty(i=-1){
  if(i!==-1&&!activeParty(i))return
  formOpen(i===-1?'新增往来方':'编辑往来方',field('partyName','名称或简称','text','required maxlength="48" value="'+displayName(i)+'" placeholder="如 甲金行、顾客乙"',true)+
    profileField(i===-1?'未分类':partyType(i))+
    (isStock(i)?'<p class="note full">已关联存料卡。改名后存料卡及历史单据同步显示新名称。</p>':
      '<label class="full accept"><input type="checkbox" id="keepStock">在对方处存料，同时开通存料卡</label>')+
    '<p class="note full">同一档案可以买入和卖出。若金料带回店内，记买入时选择本店库存即可。</p>',async()=>{
      const name=val('partyName'),error=partyError(name,i)
      if(error)return fail(error)
      if(await storeParty(name,val('profileType'),!!$('keepStock')?.checked,i)){render();partyDetail(i===-1?acc.length-1:i)}
    },i===-1?'partyList()':'partyDetail('+i+')','保存往来方')
}
function confirmPartyStatus(i){
  const action=activeParty(i)?'停用':'恢复'
  pop(action+'往来方','<div class="summary">'+displayName(i)+(isStock(i)?' · 关联存料卡将一起'+action:'')+'</div><p class="note">历史单据、存料结存、待收和待付都会保留。</p>',
    btn('取消','partyDetail('+i+')')+btn('确认'+action,'toggleParty('+i+')','primary grow'))
}
async function toggleParty(i){
  if(!isParty(i)||writing)return
  const next=structuredClone(directory),archive=activeParty(i)
  if(archive)next.archived.push(i)
  else next.archived=next.archived.filter(id=>id!==i)
  if(await storeDirectory(next,(archive?'停用':'恢复')+'往来方 '+acc[i])){render();partyDetail(i)}
}
function drawPartyPicker(){
  const q=val('pickSearch').toLowerCase().replace(/\s/g,'')
  drawPickTags('往来方类型',['公司','个人','未分类'])
  const ids=partyIds().filter(i=>activeParty(i)&&(entry.type!==DIRECT||sourceId()!==i)&&partyMatches(i,q)&&(pickTag<0||partyType(i)===['公司','个人','未分类'][pickTag]))
  $('pickList').innerHTML=ids.map(i=>
    '<button type="button" class="pickitem" onclick="chooseSupplier('+i+')"><span class="pickavatar">'+esc(acc[i].slice(0,1))+'</span><span class="grow"><span class="pickname">'+displayName(i)+'</span><span class="pickmeta">'+partyType(i)+(isStock(i)?' · 有存料卡':'')+'</span></span>'+(i===num(pickField)?'✓':'›')+'</button>').join('')||'<p class="pickempty">没有匹配的往来方，可点「新增」。</p>'
}

function receiptDetails(r){
  const paid=paidAmount(r),remaining=r.total-paid
  return '<div class="block">'+(r.material?kv('料型',r.material):'')+
    kv('销售单价',r.price==null?'未填':r.price.toFixed(4)+' 元/克')+kv('应收金额',money(r.total))+
    kv('累计实收',money(paid))+(r.voided?'':kv('待收',money(remaining)))+
    (remaining&&!r.voided?btn('登记收款','receiptPayment('+r.i+')','action primary'):'')+'</div>'+
    '<div class="block"><h3>收款记录 · '+r.pays.length+' 笔</h3>'+
    r.pays.map((p,j)=>'<div class="block">'+kv('第 '+(j+1)+' 笔 · '+p.to,money(p.amount))+kv('收款时间',p.time)+kv('经办人',p.by)+fileList(r,j)+
      (canAttach(r,j)?btn(p.files.length?'追加收款凭证':'补收款凭证','attach('+r.i+','+j+')'):'')+'</div>').join('')+'</div>'+
    btn('查看往来明细','partyDetail('+buyerOf(r)+')','action')
}
function receiptPayment(i){
  const r=data[i]
  if(!r||r.t!==5||r.voided||masked)return
  const remaining=r.total-paidAmount(r)
  if(remaining<=0)return
  formOpen('登记收款','<div class="summary full">'+subject(r)+kv('待收',money(remaining))+'仅登记已收到的款项，分次收款请修改金额。</div>'+
    field('amt','本次实收（元）','number','required inputmode="decimal" min=".01" step=".01" max="'+(remaining/100).toFixed(2)+'" value="'+(remaining/100).toFixed(2)+'"',true)+
    '<label class="full">收款方式<select id="method"><option>银行转账</option><option>现金</option><option>微信</option><option>支付宝</option><option>其他</option></select></label>'+
    field('time','收款时间','datetime-local','required min="'+r.d+'T00:00" max="'+currentDay()+'T23:59" value="'+(local?now().replace(' ','T'):currentDay()+'T10:30')+'"',true)+
    field('who','经办人','text','required maxlength="20" value="'+esc(operatorName)+'"',true),async()=>{
      const amount=Math.round(num('amt')*100)
      if(data[i]!==r||r.voided||!val('who')||!Number.isSafeInteger(amount)||amount<=0||amount>remaining)return fail('请核对经办人和待收金额。')
      const next=copyRow(i)
      next.pays.push({amount,from:acc[buyerOf(r)],to:val('method'),time:val('time').replace('T',' '),by:val('who'),files:[]})
      next.logs.unshift([operatorName,now(),'登记第 '+next.pays.length+' 笔收款'])
      if(await commit(next)){render();detail(i,'已登记收款，结存不变。')}
    },'detail('+i+')','保存收款记录')
}
