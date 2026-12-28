// Browser calculations are for review. Only the service may issue the document
// number or change balances. Work in integral milligrams and cents throughout.
export const kinds=['采购','转存','存入','取出','兑换','销售','自用']
export const choices=['采购（买入）','转存（换地方）','存入（账外转入）','取出（转到账外）','兑换','销售（卖出）','自用']
export const roles={owner:'管理账本',legacy:'原有成员',editor:'记账',viewer:'只读'}
export const methods=['现金','微信','支付宝','其他','银行转账']
export const canWrite=b=>b.receipts===true&&['owner','legacy','editor'].includes(b.role)
export const canManage=b=>canWrite(b)&&['owner','legacy'].includes(b.role)
const safe=Number.isSafeInteger
export const active=(b,i)=>Number.isInteger(i)&&!!b.directory.names[i]&&!b.directory.archived.includes(i)
export const stock=(b,i)=>active(b,i)&&b.directory.profiles[i].stock
export const party=(b,i)=>active(b,i)&&b.directory.profiles[i].type!=='本店'
export const ids=b=>b.directory.names.flatMap((n,i)=>n?[i]:[])
export const cards=b=>(b.directory.cardOrder||ids(b)).filter(i=>stock(b,i))
export const clock=(now=Date.now())=>new Date(now+8*3600_000).toISOString().slice(0,16)
export const today=()=>clock().slice(0,10)
export function need(condition,message,field){
  if(!condition)throw Object.assign(Error(message),{input:field,display:true})
}
export function day(date,field='day'){
  need(/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>='2000-01-01'&&date<=today()&&
    Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date,'请核对日期，不能晚于今天。',field)
  return date
}
export function decimal(value,places=3){
  if(!safe(value))return ''
  const n=String(Math.abs(value)).padStart(places+1,'0')
  return (value<0?'-':'')+n.slice(0,-places)+'.'+n.slice(-places)
}
function display(value,places,unit){
  if(!safe(value))return '暂无法汇总'
  const [integer,fraction]=decimal(value,places).split('.')
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+fraction+' '+unit
}
export const grams=value=>display(value,3,'克')
export const balance=value=>value<0?'我方欠料 '+grams(-value):grams(value)
export const money=value=>display(value,2,'元')
export const paySum=r=>r.pays.reduce((v,p)=>v+p.amount,0)
export function netWeight(balances){
  need(Array.isArray(balances)&&balances.every(safe),'结存数据不完整，请核对。')
  const net=Number(balances.reduce((n,mg)=>n+BigInt(mg),0n))
  need(safe(net),'总重量超过可精确表示的范围，请核对。')
  return net
}
export function settlement(row){
  if(row.voided)return '已作废'
  if(![0,5].includes(row.t))return '有效'
  if(row.total==null)return '未定价'
  const gap=row.total-paySum(row)
  if(!gap)return '已结清'
  if(gap<0)return '多付 '+money(-gap)
  return (row.t===0?'待付 ':'待收 ')+money(gap)
}
export function direction(book,row){
  const n=book.directory.names
  return row.t===0?'向 '+n[row.a]+' 买入，存到 '+n[row.b]:
    row.t===1?n[row.a]+' 转到 '+n[row.b]:
    row.t===5?'卖给 '+n[row.buyer]+'，从 '+n[row.b]+' 扣料':
    row.t===2?'存入 '+n[row.b]:'从 '+n[row.b]+' 扣料'
}
const amountMax=99_999_999_900
const weightMax=99_999_999_000
function units(input,places,max,label,field,signed=false){
  const raw=String(input??'').trim().normalize('NFKC')
  need(raw,'请填写'+label+'。',field)
  need(raw.length<=24&&/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)&&
    (signed||raw[0]!=='-'),label+'请填数字和小数点。',field)
  const [whole,frac='']=raw.replace(/^-/,'').split('.')
  need(frac.length<=places,label+'最多填 '+places+' 位小数，请重新核对。',field)
  const value=Number(whole+frac.padEnd(places,'0'))*(raw[0]==='-'?-1:1)
  need(safe(value)&&Math.abs(value)<=max,label+'太大，请检查小数点。',field)
  need(signed||value>0,label+'要大于零。',field)
  return value
}
export const weight=v=>units(v,3,weightMax,'重量','weight')
export const amount=v=>units(v,2,amountMax,'金额','amount')
export const unitPrice=v=>units(v,4,9_999_990_000,'单价','price')
export const initial=v=>String(v??'').trim()?units(v,3,weightMax,'期初重量','opening',true):0
export function calculate(mg,price){
  const cents=Number((BigInt(mg)*BigInt(price)+50000n)/100000n)
  need(safe(cents)&&cents>0&&cents<=amountMax,'计算总额超出范围，请核对单价和重量。','price')
  return cents
}
export function checkRow(b,r){
  const valid=i=>Number.isInteger(i)&&!!b.directory.names[i]
  const isStock=i=>valid(i)&&b.directory.profiles[i]?.stock
  const isParty=i=>valid(i)&&b.directory.profiles[i]?.type!=='本店'
  need(Number.isInteger(r?.i)&&r.i>=0&&r.i<b.entries&&/^[A-Za-z0-9-]{1,64}$/.test(r.id)&&
    Number.isInteger(r.t)&&!!kinds[r.t]&&isStock(r.b)&&safe(r.w)&&r.w>0&&
    (r.t===0?isParty(r.a):r.t===1?isStock(r.a)&&r.a!==r.b:r.a===r.b)&&
    Array.isArray(r.files)&&Array.isArray(r.pays)&&Array.isArray(r.logs)&&
    r.pays.every(p=>safe(p.amount)&&p.amount>0&&Array.isArray(p.files))&&safe(paySum(r))&&
    (r.total==null||safe(r.total)&&r.total>0)&&
    (r.t!==5||isParty(r.buyer)&&safe(r.total)&&paySum(r)<=r.total),
    '原单信息不完整，请重新核对。')
  return r
}
export function checkBook(b,previous){
  const d=b?.directory
  if(previous&&b&&(b.role!==previous.role||b.username!==previous.username||b.paired!==previous.paired))
    throw Object.assign(Error('登录身份已变化。'),{status:401})
  need((b?.postingMode===undefined&&b?.workOpen===undefined)||(['direct','review','approval'].includes(b?.postingMode)&&
    b.objectWrites===true&&typeof b.workOpen==='boolean'&&(b.role==='editor'||b.role==='owner'&&b.postingMode==='direct')),
    '记账方式无法核对，请检查账本服务。')
  need(typeof b?.username==='string'&&b.username.trim()&&b.receipts===true&&
    typeof b.role==='string'&&Object.hasOwn(roles,b.role)&&typeof b.paired==='boolean'&&
    (!b.paired||b.role==='editor'||b.role==='viewer')&&safe(b.entries)&&b.entries>=0&&
    safe(b.revision)&&b.revision>=b.entries&&d&&[d.names,d.profiles,d.links,d.labels,d.archived,b.opening,b.balances,b.rows].every(Array.isArray)&&
    [d.profiles,d.links,b.opening,b.balances].every(a=>a.length===d.names.length)&&
    d.names.every((n,i)=>n===null?d.profiles[i]===null:typeof n==='string'&&n&&typeof d.profiles[i]?.stock==='boolean')&&
    b.opening.every(safe)&&safe(netWeight(b.balances))&&
    [b.dueIn,b.dueOut,b.unpriced,b.overpaid].every(v=>safe(v)&&v>=0)&&
    b.before===Math.max(0,b.entries-50)&&b.rows.length===b.entries-b.before&&b.rows.every((r,i)=>r.i===b.before+i&&checkRow(b,r)),
    '账本内容不完整，请重新核对或联系管理员。')
  if(previous){
    need(b.revision>=previous.revision,'尚未取到最新账本，请稍后再核对。')
  }
  return b
}
export function changes(b,r,sign=1){
  const line=(text,i,delta)=>{
    const before=b.balances[i],after=before+delta*sign
    need(safe(after),'结存超过可精确表示的范围，请核对。')
    return [text+' · '+b.directory.names[i],balance(before)+' → '+balance(after)]
  }
  return r.t===1?[line('转出',r.a,-r.w),line('转入',r.b,r.w),['全账重量','不变，只记一张单']]:
    [line(r.t>=3?'扣料':'存入',r.b,r.t>=3?-r.w:r.w)]
}
export function entry(b,t,input){
  need(canWrite(b)&&Number.isInteger(t)&&kinds[t],'当前不能记账。')
  const trade=t===0||t===5
  if(trade)need(party(b,input.party),'请先选择交易对方。','party')
  if(t===1)need(stock(b,input.source),'请选择转出卡。','source')
  need(stock(b,input.card),'请选择可用的存料卡。','card')
  const a=t===0?input.party:t===1?input.source:input.card
  need(t!==1||a!==input.card,'转出和转入要选两张不同的卡。','card')
  const w=weight(input.weight),d=day(input.day),note=input.note.trim()
  need(t!==6||note,'请写明这次自用的用途。','note')
  const cmd={action:'create',t,a,b:input.card,w,d,note}
  const lines=[['业务日期',d],['重量',grams(w)]]
  if(t===0&&input.direct){
    need(a!==input.card,'直送采购时，卖方和收料方要不同。','card')
    cmd.direct=true
    lines.push(['直送采购','仅增加收料卡，不另记转存'])
  }
  if(trade){
    if(t===5)cmd.buyer=input.party
    lines.push([t===0?'向谁买':'卖给谁',b.directory.names[input.party]])
    const price=input.price.trim()?unitPrice(input.price):null
    if(price!=null){cmd.price=price/10000;lines.push(['单价',decimal(price,4)+' 元/克'])}
    if(input.material){cmd.material=input.material;lines.push(['料型',input.material])}
    cmd.manual=input.manual
    cmd.total=cmd.manual?amount(input.amount):price==null?null:calculate(w,price)
    need(t!==5||cmd.total!=null,'销售要填单价，或选择按单据填写总额。','price')
    lines.push([t===0?'应付':'应收',cmd.total==null?'未定价采购，不计待付':money(cmd.total)+(cmd.manual?'（按单据填写）':'')])
  }
  lines.push(...changes(b,cmd))
  if(note)lines.push(['备注',note])
  if(b.entries===0)lines.push(['首张单据','记下第一笔后，期初不能再改'])
  let similar
  for(let i=b.rows.length-1;i>=0;i--){
    const old=b.rows[i]
    if(!old.voided&&old.d===d&&old.t===t&&old.a===a&&old.b===cmd.b&&
      (t!==5||old.buyer===cmd.buyer)&&!!old.direct===!!cmd.direct&&
      old.w===w&&(old.total??null)===(cmd.total??null)){
      similar='可能已记过。相似单号 '+old.id+'。请核对原单，确实是另一笔再确认。'
      break
    }
  }
  return {cmd,lines,similar,title:'核对这笔'+(cmd.direct?'直送采购':kinds[t]),accept:'确认记账',saved:'已记账'}
}
