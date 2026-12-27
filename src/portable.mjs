// Portable files carry logical rows and original images, never executable SQL.
export const partSize=192*1024
export const fileLimit=32*1024*1024
export const filesOf=r=>[...r.files,...r.pays.flatMap(p=>p.files)]
const check=ok=>{if(!ok)throw Error('备份结构或内容无效')}
const strings=a=>Array.isArray(a)&&a.every(x=>typeof x==='string')
const unique=a=>new Set(a).size===a.length
const positive=n=>Number.isSafeInteger(n)&&n>0
const validDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d
// A counterparty can buy, sell and optionally hold stock. Local stock has no trade role.
// Historical sales keep their original customer index through the legacyBuyers map.
export function validateTrades({names,profiles,legacyBuyers,customers=[],cardOrder},rows,opening){
  const unified=profiles!==undefined
  const party=i=>Number.isInteger(i)&&!!names[i]&&profiles[i].type!=='本店'
  if(unified){
    check(Array.isArray(profiles)&&profiles.length===names.length&&Array.isArray(customers)&&!customers.length)
    profiles.forEach((p,i)=>{
      if(names[i]===null)return check(p===null)
      check(['公司','个人','未分类','本店'].includes(p?.type)&&typeof p.stock==='boolean')
      check(p.stock||p.type!=='本店'&&opening[i]===0)
    })
    if(cardOrder!==undefined){
      check(Array.isArray(cardOrder)&&unique(cardOrder)&&cardOrder.length===profiles.filter(p=>p?.stock).length)
      check(cardOrder.every(i=>Number.isInteger(i)&&profiles[i]?.stock))
    }
    check(Array.isArray(legacyBuyers)&&unique(legacyBuyers)&&legacyBuyers.every(party))
  }else{
    check(cardOrder===undefined&&legacyBuyers===undefined&&Array.isArray(customers)&&customers.every(c=>typeof c?.name==='string'&&c.name.trim()&&c.name.length<=48&&typeof c.archived==='boolean'))
    check(unique(customers.map(c=>c.name.trim().normalize('NFKC').toLowerCase())))
  }
  for(const r of rows){
    if(unified){
      check(profiles[r.b]?.stock&&(r.t===0?party(r.a):profiles[r.a]?.stock))
    }
    if(r.t===0)for(const p of r.pays)check(p.method===undefined||['现金','微信','支付宝','其他'].includes(p.method))
    if(r.t!==5)check(r.customer===undefined&&r.buyer===undefined)
    if(r.t===6)check(r.a===r.b&&typeof r.note==='string'&&r.note.trim()&&r.total==null&&r.price==null&&!r.pays.length&&!r.direct)
    if(r.t!==5)continue
    check(r.a===r.b&&!r.direct&&positive(r.total)&&r.total<=99999999900)
    if(r.buyer!==undefined)check(unified&&party(r.buyer)&&r.customer===undefined)
    else check(Number.isInteger(r.customer)&&(unified?party(legacyBuyers[r.customer]):customers[r.customer]))
    let paid=0
    for(const p of r.pays){
      check(positive(p.amount)&&validDay(p.time?.slice(0,10))&&p.time.slice(0,10)>=r.d)
      paid+=p.amount
      check(paid<=r.total)
    }
  }
}
export function validateBook(book){
  const {directory:dir,opening,rows,images}=book
  const {names,labels,links,archived=[],log}=dir
  for(const [list,max] of [[names,48],[labels,32]]){
    check(Array.isArray(list)&&unique(list.filter(Boolean))&&list.every(n=>n===null||typeof n==='string'&&n.trim()&&n.length<=max))
  }
  const vendor=i=>Number.isInteger(i)&&!!names[i]
  check(Array.isArray(archived)&&unique(archived)&&archived.every(vendor)&&strings(log))
  check(Array.isArray(links)&&links.length===names.length&&links.every((ids,i)=>Array.isArray(ids)&&unique(ids)&&(names[i]||!ids.length)&&ids.every(k=>Number.isInteger(k)&&labels[k])))
  check(Array.isArray(opening)&&opening.length===names.length&&opening.every((n,i)=>Number.isSafeInteger(n)&&(names[i]||n===0)))
  check(Array.isArray(rows)&&images&&typeof images==='object'&&!Array.isArray(images))
  validateTrades(dir,rows,opening)
  const refs=new Set(),assets=new Set()
  let net=opening.reduce((a,b)=>a+b,0),payments=0
  for(const [i,r] of rows.entries()){
    check(r.i===i&&typeof r.id==='string'&&/^[A-Za-z0-9-]{1,64}$/.test(r.id)&&!refs.has(r.id)&&validDay(r.d))
    refs.add(r.id)
    check([0,1,2,3,4,5,6].includes(r.t)&&vendor(r.a)&&vendor(r.b)&&positive(r.w)&&(r.t!==1||r.a!==r.b))
    check((r.material===undefined||['旧料','板料','散料'].includes(r.material))&&(r.direct===undefined||typeof r.direct==='boolean'))
    check(typeof r.note==='string'&&(r.voided==null||typeof r.voided==='string')&&(r.price==null||Number.isFinite(r.price)&&r.price>0)&&(r.total==null||positive(r.total)))
    check(Array.isArray(r.logs)&&r.logs.every(l=>strings(l)&&l.length===3)&&Array.isArray(r.files)&&Array.isArray(r.pays)&&(!r.t||r.t===5||!r.pays.length))
    if(!r.voided&&r.t!==1)net+=r.t>=3?-r.w:r.w
    check(Number.isSafeInteger(net))
    for(const p of r.pays){
      payments++
      check(positive(p.amount)&&strings([p.from,p.to,p.by,p.time])&&Array.isArray(p.files))
    }
    for(const f of filesOf(r)){
      check(!('url' in f||'blob' in f)&&typeof f.asset==='string'&&/^[a-f0-9]{32}$/.test(f.asset)&&!assets.has(f.asset))
      check(strings([f.type,f.src,f.who,f.time])&&(f.note==null||typeof f.note==='string'))
      assets.add(f.asset)
      const bytes=images[f.asset]
      check(typeof bytes==='string'&&bytes.length===f.chars&&f.chars<=14000000&&f.parts===Math.ceil(f.chars/partSize))
      check(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(bytes))
    }
  }
  check(Object.keys(images).length===assets.size)
  return {accounts:names.filter(Boolean).length,rows:rows.length,images:assets.size,payments,net}
}
async function digest(text){
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
}
export async function packBook(store,revision){
  const snap=await store.read()
  if(!snap)throw Error('空账本无需备份')
  if(snap.revision!==revision)throw Error('账本已更新，请重新打开后备份')
  const images={}
  let length=0
  for(const row of snap.rows)for(const f of filesOf(row)){
    length+=f.chars
    if(length>fileLimit)throw Error('原图超过便携备份上限')
    images[f.asset]=await store.getImage(f)
  }
  const book={...snap,images}
  validateBook(book)
  const body={format:'GoldLedger',version:snap.directory.profiles?3:snap.directory.customers?.length||snap.rows.some(r=>r.t>=5)?2:1,created:new Date().toISOString(),book}
  const bytes=new TextEncoder().encode(JSON.stringify({...body,checksum:await digest(JSON.stringify(body))}))
  if(bytes.length>fileLimit)throw Error('便携备份超过 32 MiB')
  return bytes
}
export async function unpackBook(bytes){
  check(bytes.byteLength<=fileLimit)
  const {checksum,...body}=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  if(body.format!=='GoldLedger'||![1,2,3].includes(body.version))throw Error('不支持的备份版本，请检查文件或升级应用')
  check(checksum===await digest(JSON.stringify(body))&&Number.isFinite(Date.parse(body.created)))
  const book=body.book
  check((body.version===3)===(book.directory.profiles!==undefined))
  if(body.version===1)check(!book.directory.customers?.length&&book.rows.every(r=>r.t<5))
  // Earlier directories have no archived list. Slot indices must stay stable.
  if(book.directory.archived===undefined)book.directory.archived=[]
  return {book,created:body.created,summary:validateBook(book)}
}

// A valid file may belong to another ledger with identical totals and revision.
// Compare a validated export against the current snapshot, including each original.
export async function matchesPortable(store,revision,book){
  const current=await store.read()
  if((current?.revision??0)!==revision)throw Error('conflict')
  if(!current||book.revision!==revision)return false
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
  const directory=d=>({...d,archived:d.archived??[]})
  if(!same(directory(current.directory),directory(book.directory))||
     !same(current.opening,book.opening)||!same(current.rows,book.rows))return false
  for(const row of current.rows)for(const file of filesOf(row)){
    if(await store.getImage(file)!==book.images[file.asset])return false
  }
  return true
}
