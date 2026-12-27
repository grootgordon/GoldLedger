import {randomBytes} from 'node:crypto'
import {validateBook,partSize} from '../src/portable.mjs'

// One company per database. Existing encrypted backup tables belong to the
// previous protocol and are never read or rewritten by these commands.
export const ledgerSchema=`
CREATE TABLE IF NOT EXISTS operators (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username text NOT NULL UNIQUE, salt bytea NOT NULL, verifier bytea NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS sessions (
  digest bytea PRIMARY KEY, operator_id integer NOT NULL, expires timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS session_owner ON sessions(operator_id);
CREATE TABLE IF NOT EXISTS company_book (
  id integer PRIMARY KEY CHECK(id=1), revision integer NOT NULL DEFAULT 0,
  entries integer NOT NULL DEFAULT 0, directory jsonb NOT NULL,
  opening jsonb NOT NULL DEFAULT '[]', balances jsonb NOT NULL DEFAULT '[]'
);
INSERT INTO company_book(id,directory) VALUES (1,
  '{"names":[],"profiles":[],"links":[],"labels":[],"archived":[],"log":[],"legacyBuyers":[]}')
  ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS entries (
  seq integer PRIMARY KEY, reference text NOT NULL UNIQUE, document jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS originals (
  asset text PRIMARY KEY, seq integer NOT NULL, mime text NOT NULL, payload bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger_events (
  revision integer PRIMARY KEY, operator_id integer NOT NULL, action text NOT NULL,
  recorded timestamptz NOT NULL DEFAULT now(), reference text
);`

const codes=['CG','ZC','CR','QC','XF','XS','ZY']
const kinds=['采购','转存','存入','取出','兑换','销售','自用']
const methods=['现金','微信','支付宝','其他']
const clock=()=>new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,16)
const check=value=>{if(!value)throw Object.assign(Error('invalid command'),{status:422})}
const text=(value,max,empty=false)=>typeof value==='string'&&value.length<=max&&(empty||value.trim())&&!value.includes('\0')
const amount=n=>Number.isSafeInteger(n)&&n>0&&n<=99999999900
const weight=n=>Number.isSafeInteger(n)&&Math.abs(n)<=99999999000
const day=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&d>='2000-01-01'&&
  Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d
const json=JSON.stringify

export async function snapshot(sql,username){
  const [state]=await sql('SELECT revision,opening,balances,directory FROM company_book WHERE id=1 FOR SHARE')
  const rows=(await sql('SELECT document FROM entries ORDER BY seq')).map(r=>r.document)
  return {...state,rows,username}
}

function updateDirectory(state,cmd,actor,time){
  const old=state.directory
  const {names,profiles,archived,links,labels,cardOrder}=cmd.directory||{}
  const dir={names,profiles,archived,links,labels,legacyBuyers:[],log:old.log}
  if(cardOrder!==undefined)dir.cardOrder=cardOrder
  const opening=cmd.opening
  check(Array.isArray(names)&&Array.isArray(labels)&&[...names,...labels].every(n=>n===null||text(n,48)))
  check(Array.isArray(opening)&&opening.every(weight)&&Array.isArray(profiles)&&Array.isArray(archived))
  try{validateBook({directory:dir,opening,rows:[],images:{}})}catch{check(false)}
  check(names.length>=old.names.length&&names.length<=old.names.length+1&&labels.length>=old.labels.length)
  for(const list of [names,labels]){
    const normalized=list.filter(Boolean).map(n=>n.trim().normalize('NFKC').toLowerCase())
    check(new Set(normalized).size===normalized.length)
  }
  for(const [i,l] of old.labels.entries())if(l===null)check(labels[i]===null)
  const changes=[]
  let changedNames=0
  for(const [i,name] of names.entries()){
    const previous=old.names[i],profile=profiles[i],before=old.profiles[i]
    check(!previous||name||!state.opening[i])
    if(previous===null)check(name===null)
    if(previous&&name){
      check((profile.type==='本店')===(before.type==='本店')&&(!before.stock||profile.stock))
    }
    if(profile)profiles[i]={type:profile.type,stock:profile.stock}
    if(!name)check(opening[i]===0)
    if(i<state.opening.length||state.entries)check(opening[i]===(state.opening[i]??0))
    if(previous!==name)check(++changedNames===1)
    if(previous!==name)changes.push('#'+(i+1)+' '+(previous||'空')+' → '+(name||'删除'))
    if(archived.includes(i)!==old.archived.includes(i))changes.push((archived.includes(i)?'停用 ':'恢复 ')+name)
  }
  dir.log.push(time+' · '+actor+' · '+(changes.join('、')||'更新档案、标签或排序'))
  state.directory=dir
  if(names.length>state.opening.length){
    state.opening.push(opening.at(-1))
    state.balances.push(opening.at(-1))
  }
}

function createEntry(state,input,time){
  const {t,a,b,w,d,note='',price=null,material,direct,buyer}=input
  const {profiles,archived}=state.directory
  const active=i=>Number.isInteger(i)&&profiles[i]&&!archived.includes(i)
  const party=i=>active(i)&&profiles[i].type!=='本店'
  check(Number.isInteger(t)&&t>=0&&t<codes.length&&day(d)&&d<=time.slice(0,10))
  check(active(b)&&profiles[b].stock&&weight(w)&&w>0&&text(note,120,t!==6))
  check(t===0?party(a):t===1?active(a)&&profiles[a].stock&&a!==b:a===b)
  check(t===5?party(buyer):buyer===undefined)
  check(direct===undefined||direct===true&&t===0&&a!==b)
  check(input.manual===undefined||typeof input.manual==='boolean')
  const i=state.entries++
  const id=codes[t]+d.slice(2).replaceAll('-','')+'-'+String(i+1).padStart(3,'0')
  const row={id,i,t,a,b,d,w,note,price,total:null,pays:[],files:[],logs:[]}
  if(t===0||t===5){
    if(material!==undefined){
      check(['板料','旧料','散料'].includes(material))
      row.material=material
    }
    if(t===5)row.buyer=buyer
    if(direct)row.direct=true
    let total=input.total??null
    if(price!==null){
      check(typeof price==='number'&&price>0&&price<=999999&&Number(price.toFixed(4))===price)
      if(!input.manual)total=Number((BigInt(w)*BigInt(Math.round(price*10000))+50000n)/100000n)
    }
    check(amount(total)||t===0&&total===null)
    row.total=total
  }else check(price===null&&input.total==null&&material===undefined)
  return row
}

function addPayment(row,p,dir,time){
  check((row.t===0||row.t===5)&&amount(p?.amount)&&text(p.by,20))
  check(typeof p.time==='string'&&/^\d{4}-\d\d-\d\d ([01]\d|2[0-3]):[0-5]\d$/.test(p.time)&&day(p.time.slice(0,10)))
  check(p.time.slice(0,10)<=time.slice(0,10))
  const pay={by:p.by,time:p.time,amount:p.amount,files:[]}
  const paid=row.pays.reduce((n,x)=>n+x.amount,p.amount)
  check(Number.isSafeInteger(paid))
  if(row.t===5){
    check(paid<=row.total&&p.time>=row.d)
    check([...methods,'银行转账'].includes(p.to))
    pay.to=p.to;pay.from=dir.names[row.buyer]
  }else if(p.method!==undefined){
    check(methods.includes(p.method))
    pay.method=pay.from=p.method;pay.to=dir.names[row.a]
  }else{
    check(text(p.from,70)&&text(p.to,70)&&p.from.trim().length>=5&&p.to.trim().length>=5)
    pay.from=p.from;pay.to=p.to
  }
  row.pays.push(pay)
}

async function attach(sql,row,cmd,who,time){
  const {payment,files}=cmd
  check(Number.isInteger(payment)&&payment>=-1&&Array.isArray(files)&&files.length>0&&files.length<=9)
  const target=payment===-1?row:row.pays[payment]
  check(target)
  for(const file of files){
    const {type,src,note='',bytes}=file||{}
    check(text(type,32)&&text(src,32)&&text(note,120,true)&&typeof bytes==='string'&&bytes.length<=14000000)
    const match=/^data:(image\/(?:png|jpeg|webp));base64,/.exec(bytes)
    check(match)
    const body=bytes.slice(match[0].length),payload=Buffer.from(body,'base64')
    check(payload.length&&payload.length<=10485760&&payload.toString('base64')===body)
    const signature=payload.subarray(0,12).toString('hex')
    check(match[1]==='image/png'?signature.startsWith('89504e470d0a1a0a'):
      match[1]==='image/jpeg'?signature.startsWith('ffd8ff'):/^52494646.{8}57454250$/.test(signature))
    const asset=randomBytes(16).toString('hex'),chars=bytes.length
    await sql('INSERT INTO originals(asset,seq,mime,payload) VALUES(?,?,?,?)',asset,row.i,match[1],payload)
    target.files.push({asset,who,time,type,src,note,chars,parts:Math.ceil(chars/partSize)})
  }
}

function applyWeight(balances,row,sign){
  if(row.t===1)balances[row.a]-=sign*row.w
  balances[row.b]+=sign*(row.t>=3?-row.w:row.w)
  check(balances.every(Number.isSafeInteger)&&Number.isSafeInteger(balances.reduce((a,b)=>a+b,0)))
}

// Hold the book lock through authorization, validation and COMMIT. The expected
// revision is single-use, including when the client loses a successful response.
export async function execute(sql,operator,cmd){
  const [state]=await sql('SELECT * FROM company_book WHERE id=1 FOR UPDATE')
  if(state.revision!==cmd?.revision)throw Object.assign(Error('conflict'),{status:409})
  const actor=operator.username,time=clock(),action=cmd.action
  let row,description
  if(action==='directory'){
    updateDirectory(state,cmd,actor,time)
    if(state.entries&&state.directory.names.includes(null)){
      const removed=state.directory.names.flatMap((v,i)=>v===null?[i]:[])
      const refs=await sql(`SELECT 1 FROM entries WHERE (document->>'a')::integer=ANY(?::integer[])
        OR (document->>'b')::integer=ANY(?::integer[]) OR (document->>'buyer')::integer=ANY(?::integer[]) LIMIT 1`,removed,removed,removed)
      check(!refs.length)
    }
  }else if(action==='opening'){
    check(!state.entries&&Array.isArray(cmd.opening)&&cmd.opening.length===state.opening.length)
    check(cmd.opening.every((v,i)=>weight(v)&&(!v||state.directory.profiles[i]?.stock)))
    state.balances=state.opening=cmd.opening
  }else{
    if(action==='create'){
      row=createEntry(state,cmd,time)
      applyWeight(state.balances,row,1)
      description='登记'+(row.direct?'直送采购':kinds[row.t])+' '+(row.w/1000).toFixed(3)+' 克'
    }else{
      check(text(cmd.reference,64))
      row=(await sql('SELECT document FROM entries WHERE reference=?',cmd.reference))[0]?.document
      check(row&&!row.voided)
      if(action==='void'){
        check(text(cmd.reason,200))
        row.voided=cmd.reason
        applyWeight(state.balances,row,-1)
        description='作废单据 · '+cmd.reason
      }else if(action==='payment'){
        addPayment(row,cmd.payment,state.directory,time)
        description='登记第 '+row.pays.length+' 笔'+(row.t===5?'收款':'打款')
      }else if(action==='attach'){
        await attach(sql,row,cmd,actor,time)
        description='添加凭证 '+cmd.files.length+' 张'
      }else check(false)
    }
    row.logs.unshift([actor,time,description])
    if(action==='create')await sql('INSERT INTO entries VALUES(?,?,?)',row.i,row.id,json(row))
    else await sql('UPDATE entries SET document=? WHERE seq=?',json(row),row.i)
  }
  check(Number.isSafeInteger(state.balances.reduce((a,b)=>a+b,0)))
  const revision=state.revision+1
  await sql('UPDATE company_book SET revision=?,entries=?,directory=?,opening=?,balances=? WHERE id=1',
    revision,state.entries,json(state.directory),json(state.opening),json(state.balances))
  await sql('INSERT INTO ledger_events(revision,operator_id,action,reference) VALUES(?,?,?,?)',revision,operator.id,action,row?.id??null)
  return {revision,row,balances:state.balances,...(!row&&{directory:state.directory,opening:state.opening})}
}
