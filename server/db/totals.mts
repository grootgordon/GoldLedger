import type { Dict, Sql } from './access.mjs'

type Payment = {amount:number,time:string}
type Entry = {
  i:number, id:string, t:number, a:number, b:number, buyer?:number,
  d:string, note:string, w:number, total:number|null, voided?:string, pays:Payment[]
}
type Fact = {kind:number,total:number|null,paid:number,voided:boolean}
type Due = {dueIn:number,dueOut:number,overpaid:number,unpriced:number}

function invalid(status:number):never {
  throw Object.assign(Error('invalid total'),{status})
}

export function checkWeightTotal(values:number[]){
  if(!values.every(Number.isSafeInteger))invalid(422)
  const net=values.reduce((a,b)=>a+BigInt(b),0n)
  if(!Number.isSafeInteger(Number(net)))invalid(422)
}
function integer(value:unknown) {
  if(!['number','string','bigint'].includes(typeof value)||!Number.isSafeInteger(Number(value)))invalid(500)
  return Number(value)
}
function due(fact?:Fact):Due {
  const result={dueIn:0,dueOut:0,overpaid:0,unpriced:0}
  if(!fact||fact.voided||(fact.kind!==0&&fact.kind!==5))return result
  if(fact.total===null)result.unpriced=1
  else{
    const gap=fact.total-fact.paid
    if(fact.kind===0)result.dueOut=Math.max(0,gap)
    else result.dueIn=Math.max(0,gap)
    result.overpaid=Math.max(0,-gap)
  }
  return result
}

export function readDue(row:Dict) {
  return {dueIn:integer(row.due_in),dueOut:integer(row.due_out),
    overpaid:integer(row.overpaid),unpriced:integer(row.unpriced)}
}

async function daily(sql:Sql,action:string,row:Entry){
  const unpriced=row.t===0&&row.total===null?1:0
  if(action==='create'){
    await sql(`INSERT INTO entry_terms(seq,terms)
      SELECT seq,string_to_array(body,NULL) || ARRAY(
        SELECT substr(body,n,3) FROM generate_series(1,length(body)-2) n ORDER BY n)
      FROM (SELECT seq,lower(reference)||lower(note) AS body FROM entry_facts WHERE seq=?) e`,row.i)
    await sql(`INSERT INTO daily_facts(day,kind,valid_count,void_count,unpriced,weight,amount,settled)
      VALUES(?,?,1,0,?,?,?,0) ON CONFLICT(day,kind) DO UPDATE SET
        valid_count=daily_facts.valid_count+1,unpriced=daily_facts.unpriced+excluded.unpriced,
        weight=daily_facts.weight+excluded.weight,amount=daily_facts.amount+excluded.amount`,
      row.d,row.t,unpriced,row.w,row.total??0)
    return
  }
  if(action==='payment'){
    const payment=row.pays.at(-1)
    if(!payment)invalid(500)
    await sql(`INSERT INTO daily_facts(day,kind,valid_count,void_count,unpriced,weight,amount,settled)
      VALUES(?,?,0,0,0,0,0,?) ON CONFLICT(day,kind) DO UPDATE SET settled=daily_facts.settled+excluded.settled`,
      payment.time.slice(0,10),row.t,payment.amount)
    return
  }
  if(action!=='void'||!row.voided)invalid(500)
  const changed=await sql(`UPDATE daily_facts SET valid_count=valid_count-1,void_count=void_count+1,
    unpriced=unpriced-?,weight=weight-?,amount=amount-? WHERE day=? AND kind=? RETURNING day`,
    unpriced,row.w,row.total??0,row.d,row.t)
  if(changed.length!==1)invalid(500)
  // Consolidate multiple payments on one day before the update. Each date
  // must be present, including dates outside the original reporting period.
  const expected=new Map<string,number>()
  for(const p of row.pays){
    const d=p.time.slice(0,10)
    expected.set(d,(expected.get(d)??0)+p.amount)
  }
  const adjusted=await sql(`UPDATE daily_facts d SET settled=d.settled-p.sum
    FROM (SELECT day,sum(amount) AS sum FROM payment_facts WHERE seq=? GROUP BY day) p
    WHERE d.day=p.day AND d.kind=? RETURNING d.day,p.sum::text AS total`,row.i,row.t)
  if(adjusted.length!==expected.size||
    adjusted.some(p=>expected.get(String(p.day))!==integer(p.total)))invalid(500)
}

// The caller already holds the book lock. No independent transaction, no
// background recomputation and no user-supplied aggregates.
export async function advanceTotals(sql:Sql,revision:number,entries:number,action:string,row?:Entry) {
  const [current]=await sql('SELECT * FROM ledger_totals WHERE id=1 FOR UPDATE')
  if(current?.revision!==revision-1||current.entries!==entries-(action==='create'?1:0))invalid(500)
  const money=readDue(current)
  if(row&&action!=='attach'){
    const paid=row.pays.reduce((n,p)=>n+p.amount,0)
    if(!Number.isSafeInteger(paid))invalid(422)
    let before=due()
    if(action==='create'){
      await sql(`INSERT INTO entry_facts(seq,reference,kind,source,destination,buyer,day,note,weight,total,paid,voided)
        VALUES(?,?,?,?,?,?,?,?,?,?,0,false)`,
        row.i,row.id,row.t,row.a,row.b,row.buyer??null,row.d,row.note,row.w,row.total)
    }else{
      const [prior]=await sql('SELECT kind,total,paid,voided,day,weight FROM entry_facts WHERE seq=? AND reference=?',row.i,row.id)
      const payment=action==='payment'?row.pays.at(-1):null
      if(!prior||prior.kind!==row.t||prior.voided||prior.day!==row.d||integer(prior.weight)!==row.w||
          (prior.total===null?null:integer(prior.total))!==row.total||
          integer(prior.paid)!==paid-(payment?.amount??0))invalid(500)
      before=due({kind:row.t,total:row.total,paid:integer(prior.paid),voided:false})
      if(payment){
        await sql('INSERT INTO payment_facts(seq,line,day,amount) VALUES(?,?,?,?)',
          row.i,row.pays.length-1,payment.time.slice(0,10),payment.amount)
      }
      await sql('UPDATE entry_facts SET paid=?,voided=? WHERE seq=?',paid,!!row.voided,row.i)
    }
    if(sql.reporting)await daily(sql,action,row)
    const after=due({kind:row.t,total:row.total,paid,voided:!!row.voided})
    for(const key of Object.keys(money) as (keyof Due)[]){
      money[key]+=after[key]-before[key]
      if(!Number.isSafeInteger(money[key])||money[key]<0)invalid(422)
    }
  }
  await sql(`UPDATE ledger_totals SET revision=?,entries=?,due_in=?,due_out=?,overpaid=?,unpriced=? WHERE id=1`,
    revision,entries,money.dueIn,money.dueOut,money.overpaid,money.unpriced)
}

export async function summaryDue(sql:Sql,book:Dict) {
  const [row]=await sql('SELECT * FROM ledger_totals WHERE id=1')
  if(row?.revision!==book.revision||row.entries!==book.entries)invalid(500)
  return readDue(row)
}
