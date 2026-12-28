import type { Client } from 'pg'
import { isDeepStrictEqual as same } from 'node:util'

type ObjectValue=Record<string, unknown>
type State={entries:number,revision:number,directory:ObjectValue,opening:number[],balances:number[]}
type Extra={left:number,payments:number,files:number,stopped:boolean}
const maxWeight=99_999_999_000, maxAmount=99_999_999_900
const codes=['CG','ZC','CR','QC','XF','XS','ZY']
const methods=['现金','微信','支付宝','其他']
const core=['id','i','t','a','b','w','price','total','note','d','buyer','material','direct']
const reason='账本存在无效关联或流水'
const receiptError='回执与原单或结存不一致'
function check(value:unknown,message=reason):asserts value {
  if(!value)throw Error(message)
}
function object(value:unknown):ObjectValue {
  check(value!==null&&typeof value==='object'&&!Array.isArray(value))
  return value as ObjectValue
}
function items(value:unknown):unknown[] {
  check(Array.isArray(value))
  return value
}
function integer(value:unknown,max=Number.MAX_SAFE_INTEGER,min=0):number {
  check(typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max)
  return value
}
function label(value:unknown,max:number,empty=false):string {
  check(typeof value==='string'&&(empty||value.trim())&&value.length<=max&&!value.includes('\0'))
  return value
}
function date(value:unknown):string {
  check(typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&value>='2000-01-01'&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value)
  return value
}
function minute(value:unknown) {
  check(typeof value==='string'&&value.length===16&&/^ ([01]\d|2[0-3]):[0-5]\d$/.test(value.slice(10)))
  return date(value.slice(0,10))
}
function unique(values:unknown[]) {
  check(new Set(values).size===values.length)
}
function directory(record:ObjectValue,opening:number[]) {
  const names=items(record.names),profiles=items(record.profiles),links=items(record.links)
  const labels=items(record.labels),archived=items(record.archived)
  const log=items(record.log)
  check([profiles,links,opening].every(a=>a.length===names.length))
  for(const [list,limit] of [[names,48],[labels,32]] as const)
    unique(list.filter(n=>n!==null).map(n=>label(n,limit).trim().normalize('NFKC').toLowerCase()))
  const present=(id:unknown)=>integer(id,names.length-1)
  const profile=(id:unknown)=>object(profiles[present(id)])
  const stock=(id:unknown)=>profile(id).stock===true
  const party=(id:unknown)=>profile(id).type!=='本店'
  for(const [i,name] of names.entries()){
    const linked=items(links[i])
    integer(opening[i],maxWeight,-maxWeight)
    if(name===null){
      check(profiles[i]===null&&opening[i]===0&&linked.length===0)
      continue
    }
    const data=profile(i)
    check(['公司','个人','未分类','本店'].includes(label(data.type,8))&&typeof data.stock==='boolean')
    if(!data.stock)check(data.type!=='本店'&&opening[i]===0)
    unique(linked)
    for(const key of linked)check(labels[integer(key,labels.length-1)])
  }
  unique(archived)
  for(const key of archived)check(names[present(key)])
  if(record.cardOrder!==undefined){
    const order=items(record.cardOrder)
    unique(order)
    check(order.length===profiles.filter(p=>p&&object(p).stock).length&&order.every(stock))
  }
  check(log.every(line=>typeof line==='string')&&items(record.legacyBuyers).length===0)
  return {stock,party,log}
}
type Directory=ReturnType<typeof directory>

function checkFiles(value:unknown) {
  const files=items(value)
  for(const f of files){
    const file=object(f)
    check(/^[0-9a-f]{32}$/.test(label(file.asset,32)))
    label(file.type,32)
    label(file.src,32)
    label(file.who,48)
    minute(file.time)
    label(file.note??'',120,true)
    const chars=integer(file.chars,14_000_000,1)
    check(file.parts===Math.ceil(chars/(192*1024))&&!('bytes' in file||'url' in file||'blob' in file))
  }
  return files.length
}

function validateEntry(doc:ObjectValue,seq:number,index:Directory,reference:unknown) {
  const kind=integer(doc.t,6)
  const day=date(doc.d)
  const trade=kind===0||kind===5
  const id=codes[kind]+day.slice(2).replaceAll('-','')+'-'+String(seq+1).padStart(3,'0')
  check(doc.id===id&&doc.id===reference&&doc.i===seq&&index.stock(doc.b))
  if(kind===0)check(index.party(doc.a))
  else if(kind===1)check(index.stock(doc.a)&&doc.a!==doc.b)
  else check(doc.a===doc.b)
  check(kind===5?index.party(doc.buyer):doc.buyer===undefined)
  check(doc.direct===undefined||doc.direct===true&&kind===0&&doc.a!==doc.b)
  integer(doc.w,maxWeight,1)
  label(doc.note,120,kind!==6)
  if(doc.voided!==undefined)label(doc.voided,200)
  const pays=items(doc.pays)
  if(!trade)check(doc.price===null&&doc.total===null&&doc.material===undefined&&pays.length===0)
  if(doc.price!==null)check(typeof doc.price==='number'&&doc.price>0&&doc.price<=999999&&Number(doc.price.toFixed(4))===doc.price)
  if(doc.material!==undefined)check(['旧料','板料','散料'].includes(label(doc.material,4)))
  if(doc.total!==null)integer(doc.total,maxAmount,1)
  else check(kind!==5)
  let paid=0
  let files=checkFiles(doc.files)
  for(const value of pays){
    const item=object(value)
    const when=minute(item.time)
    paid=integer(paid+integer(item.amount,maxAmount,1))
    label(item.by,20)
    if(kind===5){
      check(when>=day&&paid<=Number(doc.total)&&item.method===undefined)
      label(item.from,48)
      check([...methods,'银行转账'].includes(label(item.to,10)))
    }else if(item.method===undefined){
      check(label(item.from,70).trim().length>=5&&label(item.to,70).trim().length>=5)
    }else{
      check(methods.includes(label(item.method,10))&&item.from===item.method)
      label(item.to,48)
    }
    files+=checkFiles(item.files)
  }
  const logs=items(doc.logs)
  const attachments=logs.length-1-pays.length-(doc.voided?1:0)
  check(attachments>=0&&files>=attachments&&files<=attachments*9)
  return {logs,pays,files}
}

function compareImages(current:unknown,old:unknown) {
  const prior=items(old)
  check(same(items(current).slice(0,prior.length),prior),receiptError)
  return prior.length
}

function checkReceiptRow(old:ObjectValue,doc:ObjectValue,change:Extra) {
  check(core.every(key=>doc[key]===old[key])&&old.voided===(change.stopped?doc.voided:undefined),receiptError)
  check(same(items(doc.logs).slice(change.left),old.logs),receiptError)
  const pays=items(old.pays),final=items(doc.pays)
  check(pays.length===change.payments,receiptError)
  let files=compareImages(doc.files,old.files)
  for(const [i,value] of pays.entries()){
    const {files:images,...pay}=object(value)
    const {files:finalImages,...later}=object(final[i])
    check(same(pay,later),receiptError)
    files+=compareImages(finalImages,images)
  }
  check(files===change.files,receiptError)
}

// Check posted business details even after expiration of the receipt body.
// Use the immutable submission and the payment at this revision. Later name
// changes, file uploads and voids must not change what was recorded then.
function checkSubmission(input:ObjectValue,doc:ObjectValue,balances:bigint[],step:Extra) {
  const error='提交与入账明细不一致'
  const scope=object(input.scope),names=items(scope.names)
  check(names.length===(doc.t===5?3:2),error)
  if(input.action==='create'){
    check(['t','a','b','buyer','d','w','material','direct'].every(key=>input[key]===doc[key])&&
      (input.note??'')===doc.note&&(input.price??null)===doc.price,error)
    const debit=doc.t===1?doc.a:Number(doc.t)>=3?doc.b:undefined
    if(debit===undefined)check(scope.debit===undefined,error)
    else check(scope.debit===Number(balances[integer(debit,balances.length-1)]),error)
    // Independent decimal conversion and half-cent boundary for automatic
    // pricing. The write side uses scaled multiplication and integer division.
    if(doc.price!==null&&!input.manual){
      const units=BigInt(Number(doc.price).toFixed(4).replace('.',''))*BigInt(integer(doc.w,maxWeight,1))
      const cents=units/100000n+(units%100000n>=50000n?1n:0n)
      check(doc.total===Number(cents),error)
    }else check(doc.total===(input.total??null),error)
    return
  }
  check(input.action==='payment'&&input.reference===doc.id&&
    scope.changes===items(doc.logs).length-step.left-1,error)
  const payment=object(input.payment),posted=object(items(doc.pays)[step.payments-1])
  check(['time','amount','by'].every(key=>posted[key]===payment[key]),error)
  if(doc.t===5)check(posted.to===payment.to&&posted.from===names[2],error)
  else if(payment.method!==undefined){
    check(posted.method===payment.method&&posted.from===payment.method&&posted.to===names[0],error)
  }else check(posted.method===undefined&&posted.from===payment.from&&posted.to===payment.to,error)
}

// Stream by immutable revision. Keep just a counter for documents with further
// changes. The current document suffices because payments, files and activity
// are append-only. No binary payloads are loaded during this pass.
export async function reconcile(client:Client,schema:string,version:number,book:State) {
  check(/^[a-z_][a-z0-9_]{0,62}$/.test(schema))
  const index=directory(book.directory,book.opening)
  const ns='"'+schema+'".'
  const scope=(version>=2?'r.result,r.operation_id':'NULL AS result')+(version>=8?',d.command':'')
  const join=(version>=2?' LEFT JOIN '+ns+'operation_receipts r ON r.revision=l.revision ':'')+
    (version>=8?' LEFT JOIN '+ns+'posting_documents d ON d.revision=l.revision ':'')
  const balances=book.opening.map(n=>BigInt(n))
  const pending=new Map<number,Extra>()
  let revision=0,entries=0,logs=0
  let net=balances.reduce((a,b)=>a+b,0n)
  check(Number.isSafeInteger(Number(net)))
  while(revision<book.revision){
    const events=await client.query(
      'SELECT l.revision,l.action,l.reference,o.username,e.seq,e.document,'+scope+
      ' FROM '+ns+'ledger_events l LEFT JOIN '+ns+'operators o ON o.id=l.operator_id'+
      ' LEFT JOIN '+ns+'entries e ON e.reference=l.reference'+join+
      ' WHERE l.revision>$1 ORDER BY l.revision LIMIT 250',[revision])
    check(events.rowCount,'账本流水不连续')
    for(const event of events.rows){
      check(event.revision===++revision)
      const actor=label(event.username,48)
      const action=event.action
      const result=event.result==null?null:object(event.result)
      if(result)check(result.revision===revision&&Array.isArray(result.balances),receiptError)
      if(result&&(result.before!==undefined||result.operationId!==undefined)){
        const before=object(result.before)
        check(result.operationId===event.operation_id&&before.revision===revision-1&&
          before.entries===entries&&action!=='directory'&&action!=='opening',receiptError)
        const previous=items(before.balances)
        check(previous.length===items(result.balances).length&&previous.length<=balances.length&&
          previous.every((n,i)=>Number.isSafeInteger(n)&&n===Number(balances[i])),receiptError)
      }
      if(action==='opening'||action==='directory'){
        check(event.reference===null&&event.document===null)
        if(action==='directory'){
          // A single change may toggle every active card. Each status adds
          // up to 48 name characters, a 3-character prefix and one separator.
          // The prefix, actor and at most one rename fit in 192 characters.
          // Assigned slots never shrink, including when a card is retired.
          const line=label(index.log[logs++],Math.max(4096,192+52*book.opening.length))
          check(line.slice(16).startsWith(' · '+actor+' · '))
        }else check(entries===0)
        if(result){
          check(result.row===undefined,receiptError)
          const past=items(result.opening).map(v=>integer(v,maxWeight,-maxWeight))
          const then=directory(object(result.directory),past)
          check(then.log.length===logs&&past.length<=balances.length,receiptError)
          if(action==='directory')check(then.log.at(-1)===index.log[logs-1],receiptError)
          if(entries===0)check(same(result.balances,past),receiptError)
          else check(same(past,book.opening.slice(0,past.length)),receiptError)
        }
      }else{
        const doc=object(event.document),seq=integer(event.seq,book.entries-1)
        let change:Extra
        if(action==='create'){
          check(seq===entries++)
          const meta=validateEntry(doc,seq,index,event.reference)
          change={left:meta.logs.length,payments:0,files:0,stopped:false}
        }else{
          const previous=pending.get(seq)
          check(previous&&!previous.stopped&&seq<entries&&doc.id===event.reference)
          change=previous
        }
        const log=items(items(doc.logs)[--change.left])
        check(log.length===3&&log[0]===actor)
        minute(log[1])
        const description=label(log[2],512)
        if(action==='void'){
          check(doc.voided&&change.left===0)
          change.stopped=true
        }else if(action==='payment'){
          check(++change.payments<=items(doc.pays).length)
        }else if(action==='attach'){
          const match=/^添加凭证 ([1-9]) 张$/.exec(description)
          check(match)
          change.files+=Number(match[1])
        }else check(action==='create')
        if(event.command!=null)checkSubmission(object(event.command),doc,balances,change)
        if(action==='void'||action==='create'){
          const weight=BigInt(integer(doc.w,maxWeight,1))*(action==='void'?-1n:1n)
          const a=integer(doc.a,balances.length-1),b=integer(doc.b,balances.length-1)
          if(doc.t===1)balances[a]-=weight
          const delta=Number(doc.t)>=3?-weight:weight
          balances[b]+=delta
          if(doc.t!==1)net+=delta
          check([balances[a],balances[b],net].every(v=>Number.isSafeInteger(Number(v))))
        }
        if(result)checkReceiptRow(object(result.row),doc,change)
        if(change.left===0){
          const count=items(doc.files).length+items(doc.pays).reduce<number>(
            (n,p)=>n+items(object(p).files).length,0)
          check(change.payments===items(doc.pays).length&&change.files===count&&change.stopped===!!doc.voided)
          pending.delete(seq)
        }else pending.set(seq,change)
      }
      if(result&&entries>0){
        const values=items(result.balances)
        check(values.length<=balances.length&&values.every((v,i)=>Number.isSafeInteger(v)&&v===Number(balances[i]))&&
          balances.slice(values.length).every(n=>n===0n),receiptError)
        if(event.document)check(values.length>Math.max(event.document.a,event.document.b,event.document.buyer??0),receiptError)
      }
    }
  }
  check(revision===book.revision&&entries===book.entries&&logs===index.log.length&&pending.size===0)
  if(balances.some((n,i)=>n!==BigInt(book.balances[i])))throw Error('账本重算结存不一致')
}
