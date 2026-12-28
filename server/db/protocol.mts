import { createHash, type Hash } from 'node:crypto'
import { summaryDue } from './totals.mts'

import type { Sql } from './access.mts'
import {workflowStatus} from './business.mts'
type Operator = { id: number, username: string, role?: string, paired?: boolean }
export type Result = {
  revision: number, balances: number[], operationId?:string, row?:{id:string}
  ticket?:{number:number,mode:string,state:string}
}
type Command = Record<string,unknown>
function reject(status: number): never {
  throw Object.assign(Error('request rejected'),{status})
}

// Same UTF-8 JSON as the first receipt format, without concatenating every
// image into a second large JS string. JSON.stringify handles all escapes.
function canonical(hash:Hash, value: unknown, depth=0): void {
  if (depth>48) reject(422)
  if (typeof value==='string'&&value.length>4096&&!/["\\\x00-\x1f\ud800-\udfff]/.test(value)) {
    hash.update('"').update(value).update('"')
    return
  }
  if (value===null || typeof value!=='object') {
    const part=JSON.stringify(value)
    if(part===undefined)reject(422)
    hash.update(part)
    return
  }
  if (Array.isArray(value)) {
    hash.update('[')
    for(let i=0;i<value.length;i++){
      if(i)hash.update(',')
      canonical(hash,value[i],depth+1)
    }
    hash.update(']')
    return
  }
  const object=value as Record<string,unknown>
  hash.update('{')
  let first=true
  for(const k of Object.keys(object).sort()){
    if(!first)hash.update(',')
    first=false
    hash.update(JSON.stringify(k)).update(':')
    canonical(hash,object[k],depth+1)
  }
  hash.update('}')
}

export async function receipt(sql: Sql, actor: Operator, id: string, hash?: string, cancellations=false, probe=false) {
  // A single statement also gives an unlocked probe a consistent answer
  // when an approval publishes a receipt while the request is arriving.
  const [record]=sql.workflow?await sql(`SELECT r.operator_id, r.request_hash, r.result,
    r.expires<=clock_timestamp() AS expired, d.id AS number, d.operator_id AS member,
    d.request_hash AS digest, d.mode, d.state, d.received_revision, d.revision,
    d.submitted+interval '30 days'<=clock_timestamp() AS aged,
    e.actor_id AS decision, c.operator_id AS stopped
    FROM (SELECT ?::text AS operation_id) AS k
    LEFT JOIN operation_receipts r USING(operation_id)
    LEFT JOIN posting_documents d USING(operation_id)
    LEFT JOIN posting_events e USING(operation_id)
    LEFT JOIN cancelled_operations c USING(operation_id)`,id)
    :await sql(`SELECT operator_id, request_hash, result,
      expires<=clock_timestamp() AS expired FROM operation_receipts WHERE operation_id=?`,id)
  if(record?.operator_id!=null){
    if(record.operator_id!==actor.id)reject(404)
    if(record.expired||!record.result)reject(410)
    if(hash&&hash!==record.request_hash)reject(409)
    return record.result
  }
  if(record?.number!=null){
    if(record.member!==actor.id)reject(404)
    if(record.revision!=null)reject(500)
    if(record.aged)reject(410)
    if(hash&&hash!==record.digest)reject(409)
    if(record.mode!=='approval'||!['pending','rejected','withdrawn'].includes(String(record.state)))reject(500)
    return {operationId:id,revision:record.received_revision,balances:[],
      ticket:{number:record.number,mode:'approval',state:record.state}}
  }
  if(record?.decision!=null)reject(record.decision===actor.id?409:404)
  if(cancellations){
    const stopped=sql.workflow?record.stopped:
      (await sql('SELECT operator_id FROM cancelled_operations WHERE operation_id=?',id))[0]?.operator_id
    if(stopped!=null)reject(stopped===actor.id?409:404)
  }
  if(hash||probe)return null
  reject(404)
}

export function prepare(command: Command, supported: boolean) {
  if (command?.operationId===undefined) return null
  const {operationId:id,...body}=command
  if (!supported || typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id)) reject(422)
  // Hashing (including image data) must not hold a connection or ledger lock.
  const digest=createHash('sha256')
  canonical(digest,body)
  return {id,hash:digest.digest('hex')}
}

export async function recordReceipt(sql:Sql,actor:Operator,request:NonNullable<ReturnType<typeof prepare>>,result:Result){
  await sql(`INSERT INTO operation_receipts(operation_id,operator_id,request_hash,revision,result)
    VALUES(?,?,?,?,?::jsonb)`,request.id,actor.id,request.hash,result.revision,JSON.stringify(result))
}

export async function submit(sql: Sql, actor: Operator, request: ReturnType<typeof prepare>,
                             run: (locked?:Record<string,unknown>)=>Promise<Result>, cancellations=false, includeSummary=false) {
  // Hold the same ledger lock through validation, posting and receipt.
  // Read the current state once and pass it only to this transaction's writer.
  const locked=(request||sql.workflow)?(await sql('SELECT * FROM company_book WHERE id=1 FOR UPDATE'))[0]:undefined
  if(!request)return run(locked)
  const {id,hash}=request
  const earlier=await receipt(sql,actor,id,hash,cancellations)
  if (earlier) return earlier
  const result=await run(locked)
  if(result.ticket?.state==='pending')return result
  await recordReceipt(sql,actor,request,result)
  // Only a new write can return the matching page. Never include a page in
  // the stored receipt or attach today's page to yesterday's replay.
  if(includeSummary){
    const summary=await readPage(sql,actor,'/api/ledger/summary',true)
    if(summary.revision!==result.revision)reject(500)
    return {...result,summary}
  }
  return result
}

// An in-flight save and an explicit stop contend for the same book lock.
// The stop is terminal for this ID, even when its own response was lost.
export async function resolveOperation(sql:Sql,actor:Operator,id:string,revision:unknown) {
  if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0)reject(400)
  if(actor.role==='viewer')reject(403)
  const [book]=await sql('SELECT revision FROM company_book WHERE id=1 FOR UPDATE')
  if(revision>Number(book.revision))reject(409)
  const result=await receipt(sql,actor,id,undefined,false,true)
  if(result){
    const saved=result as Result
    const unposted=saved.ticket?.mode==='approval'&&saved.ticket.state!=='approved'
    if(unposted?saved.revision<revision:saved.operationId===id?saved.revision<=revision:saved.revision!==revision+1)reject(409)
    return {state:'confirmed',result}
  }
  const [previous]=await sql('SELECT operator_id,revision FROM cancelled_operations WHERE operation_id=?',id)
  if(previous){
    if(previous.operator_id!==actor.id)reject(404)
    if(previous.revision!==revision)reject(409)
  }else{
    await sql('INSERT INTO cancelled_operations(operation_id,operator_id,revision) VALUES(?,?,?)',id,actor.id,revision)
  }
  return {state:'cancelled'}
}

const cursor=/^\/api\/ledger\/page\/(0|[1-9]\d{0,9})\/([1-9]\d{0,9})\/([1-9]\d{0,3})$/
export function bookLock(sql:Sql){
  return sql.snapshot?'':' FOR SHARE'
}
export async function readRevision(sql: Sql, actor: Operator, expected:unknown, receipts:boolean, work?:unknown){
  if(expected===undefined)return (await sql('SELECT revision FROM company_book WHERE id=1'))[0]
  if(typeof expected!=='string'||!/^(0|[1-9]\d{0,9})$/.test(expected)||Number(expected)>2147483647)reject(400)
  const [head]=await sql('SELECT revision FROM company_book WHERE id=1'+bookLock(sql))
  if(Number(expected)>Number(head.revision))reject(409)
  if(Number(expected)===head.revision){
    if(work===undefined||!sql.workflow)return head
    if(typeof work!=='string'||!/^(direct|approval|review)\.[01]$/.test(work))reject(400)
    const state=await workflowStatus(sql,actor)
    if(!state.postingMode||work===state.postingMode+'.'+Number(state.workOpen))return head
  }
  return readPage(sql,actor,'/api/ledger/summary',receipts)
}
export async function readPage(sql: Sql, actor: Operator, url: string, receipts: boolean):Promise<Record<string,unknown>> {
  const summary=url==='/api/ledger/summary'
  const match=cursor.exec(url)
  if (!summary && !match) reject(400)
  const limit=match?Number(match[3]):50
  if (limit>1000) reject(400)
  const [book]=await sql((summary?
    'SELECT revision,entries,opening,balances,directory FROM company_book WHERE id=1':
    'SELECT revision,entries FROM company_book WHERE id=1')+bookLock(sql))
  const count=Number(book.entries)
  const before=match?Number(match[2]):count
  if (match && Number(match[1])!==book.revision) reject(409)
  if (before>count) reject(400)
  const start=Math.max(0,before-limit)
  const entries=await sql('SELECT document FROM entries WHERE seq>=? AND seq<? ORDER BY seq',start,before)
  if (entries.length!==before-start) reject(500)
  const rows=entries.map(({document},i)=>{
    if ((document as {i:number})?.i!==start+i) reject(500)
    return document
  })
  const totals=summary&&sql.facts?await summaryDue(sql,book):{}
  const supports=receipts&&sql.reporting
  const workflow=summary&&supports?await workflowStatus(sql,actor):{}
  return {...book,...totals,...workflow,rows,before:start, ...(summary?{username:actor.username,receipts,role:actor.role,paired:actor.paired,
    ...(supports&&{objectWrites:true})}:{})}
}
