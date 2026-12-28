import { reject, type Dict, type Actor, type Sql } from './access.mts'
import { summaryDue } from './totals.mts'
import { bookLock } from './protocol.mts'

type Book={ revision:number,entries:number,balances:number[],directory:{names:(string|null)[]} }
const kinds=['采购','转存','存入','取出','兑换','销售','自用']
function int(value:unknown,maximum=2147483647,minimum=0):number {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<minimum||value>maximum)reject(400)
  return value
}
function exact(value:unknown) {
  const n=Number(value)
  if(value==null||!Number.isSafeInteger(n))reject(500)
  return n
}
function day(value:unknown) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<'2000-01-01'||
    !Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)reject(400)
  return value
}

async function consistentBook(sql:Sql,revision:unknown) {
  const version=int(revision)
  const [state]=await sql('SELECT revision,entries,balances,directory FROM company_book WHERE id=1'+bookLock(sql))
  if(state.revision!==version)reject(409)
  await summaryDue(sql,state)
  return state as Book
}

export async function findEntry(sql:Sql,url:string) {
  const match=/^\/api\/ledger\/entry\/(0|[1-9]\d{0,9})\/(0|[1-9]\d{0,9})$/.exec(url)
  if(!match)reject(400)
  const revision=int(Number(match[1])),i=int(Number(match[2]))
  const [book]=await sql('SELECT revision,entries FROM company_book WHERE id=1'+bookLock(sql))
  if(book.revision!==revision)reject(409)
  if(i>=Number(book.entries))reject(404)
  const [entry]=await sql('SELECT document FROM entries WHERE seq=?',i)
  if((entry?.document as Dict)?.i!==i)reject(500)
  return {revision,row:entry.document}
}

const conditions=new Map<string,string>([
  ['valid','NOT voided'],
  ['void','voided'],
  ['dueIn','NOT voided AND kind=5 AND paid<total'],
  ['dueOut','NOT voided AND kind=0 AND paid<total'],
  ['unpriced','NOT voided AND kind=0 AND total IS NULL'],
  ['overpaid','NOT voided AND kind=0 AND paid>total']
])

async function search(sql:Sql,book:Book,input:Dict) {
  const limit=input.limit===undefined?50:int(input.limit,100,1)
  const before=input.before===undefined?book.entries:int(input.before,book.entries)
  const clauses=['seq<?']
  const values:unknown[]=[before]
  if(input.t!==undefined){
    clauses.push('kind=?')
    values.push(int(input.t,6))
  }
  if(input.card!==undefined){
    const id=int(input.card,book.directory.names.length-1)
    if(!book.directory.names[id])reject(400)
    clauses.push('(source=? OR destination=? OR buyer=?)')
    values.push(id,id,id)
  }
  if(input.from!==undefined){
    clauses.push('day>=?')
    values.push(day(input.from))
  }
  if(input.to!==undefined){
    clauses.push('day<=?')
    values.push(day(input.to))
  }
  if(input.from&&input.to&&String(input.from)>String(input.to))reject(400)
  if(input.status!==undefined){
    const expr=typeof input.status==='string'&&conditions.get(input.status)
    if(!expr)reject(400)
    clauses.push(expr)
  }
  if(input.q!==undefined){
    if(typeof input.q!=='string'||input.q.length>64||!input.q.trim()||/[\0\uD800-\uDFFF]/u.test(input.q))reject(400)
    const q=input.q.trim().toLowerCase()
    const cards=book.directory.names.flatMap((name,i)=>name?.toLowerCase().includes(q)?[i]:[])
    if(sql.reporting&&!cards.length){
      const chars=Array.from(q)
      const parts=chars.length<3?chars:chars.slice(2).map((_,i)=>chars.slice(i,i+3).join(''))
      // This narrows candidates only. Keep exact substring checks below,
      // including matches across reordered or repeated characters.
      clauses.push('seq IN (SELECT seq FROM entry_terms WHERE terms @> ?::text[])')
      values.push([...new Set(parts)])
    }
    const fields=['position(? in lower(reference))>0','position(? in lower(note))>0']
    values.push(q,q)
    if(cards.length){
      fields.push('source=ANY(?::int[])','destination=ANY(?::int[])','buyer=ANY(?::int[])')
      values.push(cards,cards,cards)
    }
    clauses.push('('+fields.join(' OR ')+')')
  }
  // Bind all search values, including literal percent signs and underscores.
  const page=await sql(`SELECT f.seq,e.document FROM (
    SELECT seq FROM entry_facts WHERE ${clauses.join(' AND ')} ORDER BY seq DESC LIMIT ?
    ) f LEFT JOIN entries e USING(seq) ORDER BY f.seq DESC`,...values,limit+1)
  const rows=page.slice(0,limit).map(({seq,document})=>{
    if((document as Dict)?.i!==seq)reject(500)
    return document
  }).reverse()
  return {revision:book.revision,rows,before:page.length>limit?page[limit-1].seq:0}
}

const sign=(kind:number)=>kind===1?0:kind>=3?-1:1
async function report(sql:Sql,book:Book,from:string,to:string) {
  const items=sql.reporting?await sql(`SELECT kind,
    coalesce(sum(valid_count) FILTER(WHERE day<=?),0)::int AS count,
    coalesce(sum(weight) FILTER(WHERE day<=?),0)::text AS weight,
    sum(weight)::text AS since,
    coalesce(sum(amount) FILTER(WHERE day<=?),0)::text AS amount,
    coalesce(sum(unpriced) FILTER(WHERE day<=?),0)::int AS unpriced,
    coalesce(sum(void_count) FILTER(WHERE day<=?),0)::int AS voided,
    coalesce(sum(settled) FILTER(WHERE day<=?),0)::text AS settled
    FROM daily_facts WHERE day>=? GROUP BY kind`,to,to,to,to,to,to,from):
    await sql(`SELECT kind,
    count(*) FILTER (WHERE NOT voided AND day<=?)::int AS count,
    coalesce(sum(weight) FILTER (WHERE NOT voided AND day<=?),0)::text AS weight,
    coalesce(sum(weight) FILTER (WHERE NOT voided),0)::text AS since,
    coalesce(sum(total) FILTER (WHERE NOT voided AND day<=?),0)::text AS amount,
    count(*) FILTER (WHERE NOT voided AND day<=? AND kind=0 AND total IS NULL)::int AS unpriced,
    count(*) FILTER (WHERE voided AND day<=?)::int AS voided
    FROM entry_facts WHERE day>=? GROUP BY kind`,to,to,to,to,to,from)
  const payments=sql.reporting?items.filter(row=>row.kind===0||row.kind===5)
    .map(row=>({kind:row.kind,amount:row.settled})):
    await sql(`SELECT e.kind,sum(p.amount)::text AS amount FROM payment_facts p
    JOIN entry_facts e ON e.seq=p.seq
    WHERE NOT e.voided AND p.day>=? AND p.day<=? GROUP BY e.kind`,from,to)
  const weights=Array<number>(7).fill(0),counts=Array<number>(7).fill(0)
  let net=book.balances.reduce((sum,n)=>sum+BigInt(exact(n)),0n)
  let purchaseTotal=0,saleTotal=0,received=0,paid=0,unpriced=0,voided=0
  for(const row of items){
    const kind=exact(row.kind)
    counts[kind]=exact(row.count)
    weights[kind]=exact(row.weight)
    net-=BigInt(String(row.since))*BigInt(sign(kind))
    if(kind===0)purchaseTotal=exact(row.amount)
    if(kind===5)saleTotal=exact(row.amount)
    unpriced+=exact(row.unpriced)
    voided+=exact(row.voided)
  }
  for(const row of payments){
    if(row.kind===5)received=exact(row.amount)
    else if(row.kind===0)paid=exact(row.amount)
    else reject(500)
  }
  const openingMg=exact(net)
  const closingMg=exact(weights.reduce((sum,w,t)=>sum+BigInt(w)*BigInt(sign(t)),net))
  return {revision:book.revision,from,to,openingMg,closingMg,weights,counts,
    purchaseTotal,saleTotal,received,paid,unpriced,voided}
}

function literal(value:string) {
  const clean=value.replace(/[\x00-\x1f\x7f]/g,' ').replace(/"/g,'""')
  const prefix=/^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(clean)?"'":''
  return '"'+prefix+clean+'"'
}
function decimal(value:unknown,digits:number) {
  if(value==null)return ''
  const s=String(exact(value)).padStart(digits+1,'0')
  return s.slice(0,-digits)+'.'+s.slice(-digits)
}
async function exportPage(sql:Sql,book:Book,input:Dict,from:string,to:string) {
  const before=input.before===undefined?book.entries:int(input.before,book.entries)
  const page=await sql(`SELECT f.seq,f.reference,f.day,f.kind,f.source,f.destination,f.buyer,
      f.weight,f.total,f.voided,coalesce((SELECT sum(p.amount) FROM payment_facts p
      WHERE p.seq=f.seq AND p.day<=?),0)::text AS settled
    FROM entry_facts f WHERE f.day>=? AND f.day<=? AND f.seq<? ORDER BY f.seq DESC LIMIT 1001`,
    to,from,to,before)
  const names=book.directory.names
  const name=(i:unknown)=>names[exact(i)]??reject(500)
  let csv=input.before===undefined?'\ufeff业务日期,单号,业务,状态,往来方,转出或扣料卡,存入卡,重量（克）,总额（元）,已收付（元）\r\n':''
  for(const row of page.slice(0,1000)){
    const kind=exact(row.kind)
    const partner=kind===0?name(row.source):kind===5?name(row.buyer):''
    const src=kind===1?name(row.source):kind>=3?name(row.destination):''
    const dst=kind<3?name(row.destination):''
    const status=row.voided?'已作废':kind===0&&row.total===null?'未定价':'有效'
    csv+=[literal(String(row.day)),literal(String(row.reference)),kinds[kind],status,
      literal(partner),literal(src),literal(dst),decimal(row.weight,3),decimal(row.total,2),
      kind===0||kind===5?decimal(row.settled,2):''].join(',')+'\r\n'
  }
  return {revision:book.revision,csv,before:page.length>1000?page[999].seq:0}
}

export async function readQuery(sql:Sql,actor:Actor,path:string,input:Dict) {
  if(path==='/api/export'&&actor.role!=='owner'&&actor.role!=='legacy')reject(403)
  const book=await consistentBook(sql,input.revision)
  if(path==='/api/search')return search(sql,book,input)
  const from=day(input.from),to=day(input.to)
  if(from>to)reject(400)
  if(path==='/api/report')return report(sql,book,from,to)
  if(path==='/api/export')return exportPage(sql,book,input,from,to)
  reject(404)
}
