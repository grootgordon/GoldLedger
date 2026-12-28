import {checkWriteAccess,object,reject,type Actor,type Dict,type Sql} from './access.mts'
import {BusinessConflict,checkConditions,conflict,isMode,postingMode,type BusinessSnapshot,type Mode} from './business.mts'
import {prepare,recordReceipt,type Result} from './protocol.mts'
import {tradeTotal} from './trade.mts'

type Request=ReturnType<typeof prepare>
export type Execute=(sql:Sql,actor:Actor,cmd:Dict,preview?:boolean,locked?:Dict)=>Promise<Result>

function only(data:Dict,fields:string[]){
  if(!Object.keys(data).every(key=>fields.includes(key)))reject(422)
}

function number(value:unknown):number {
  if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>2147483647)reject(422)
  return value
}

// Only store an explicitly allowed, bounded command. Never copy images,
// session fields or arbitrary nested request data to the review queue.
export function checkDocument(input:Dict,mode:Mode){
  if(Buffer.byteLength(JSON.stringify(input))>12000)reject(422)
  const scope=object(input.scope)
  only(scope,['names','changes','debit','mode'])
  if((scope.mode===undefined?'direct':scope.mode)!==mode)conflict('policy')
  if(!Array.isArray(scope.names)||scope.names.some(n=>typeof n!=='string'||!n||n.length>48))reject(422)
  if(input.action==='create'){
    only(input,['operationId','action','scope','t','a','b','buyer','d','w','price','manual','material','direct','total','note'])
    if(scope.changes!==undefined||input.total!=null&&(!Number.isSafeInteger(input.total)||Number(input.total)<=0))reject(422)
  }else if(input.action==='payment'){
    only(input,['operationId','action','scope','reference','payment'])
    if(scope.debit!==undefined)reject(422)
    const payment=object(input.payment)
    only(payment,['amount','by','time','method','from','to'])
    if(['by','time','method','from','to'].some(k=>payment[k]!==undefined&&
        (typeof payment[k]!=='string'||payment[k].length>70)))reject(422)
  }else reject(422)
}

// Called after the operation lookup, in the same locked transaction. Old
// requests cannot bypass the configured process by omitting a capability.
export async function postDocument(sql:Sql,actor:Actor,input:Dict,request:Request,execute:Execute,locked?:Dict){
  if(!sql.workflow||input.action!=='create'&&input.action!=='payment')return execute(sql,actor,input,false,locked)
  const mode=await postingMode(sql,actor)
  if(input.scope===undefined||!request){
    if(mode!=='direct')conflict('policy')
    return execute(sql,actor,input,false,locked)
  }
  checkDocument(input,mode)
  const pending=mode==='approval'
  const result=await execute(sql,actor,input,pending,locked)
  const state=pending?'pending':mode==='review'?'reviewing':'posted'
  const [doc]=await sql(`INSERT INTO posting_documents
    (operation_id,operator_id,request_hash,mode,state,command,received_revision,revision,reference)
    VALUES(?,?,?,?,?,?::jsonb,?,?,?) RETURNING id`,
    request.id,actor.id,request.hash,mode,state,JSON.stringify(input),
    result.revision-(pending?0:1),pending?null:result.revision,result.row?.id??input.reference??null)
  if(mode==='direct')return {...result,documentNumber:number(doc.id)}
  return {...result,operationId:request.id,ticket:{number:number(doc.id),mode,state}}
}

async function activeEditor(sql:Sql,id:number):Promise<Actor>{
  const [user]=await sql(`SELECT o.id,o.username,a.role,a.paired FROM operators o
    JOIN operator_access a ON o.id=a.operator_id
    WHERE o.id=? AND o.enabled AND a.role='editor' FOR SHARE OF o,a`,id)
  if(!user)conflict('member')
  return {id,username:String(user.username),role:'editor',paired:user.paired===true}
}

const transitions=new Map([
  ['approve','approved'],['reject','rejected'],['withdraw','withdrawn'],['review','reviewed']
])

// The caller owns a distinct operation ID for a decision. Replaying that exact
// action after a timeout returns the same acknowledgement without re-posting.
export async function decide(sql:Sql,actor:Actor,input:Dict,execute:Execute){
  if(!sql.workflow)reject(404)
  if(input.action==='reject'&&typeof input.reason==='string')input={...input,reason:input.reason.trim()}
  const request=prepare(input,true)
  if(!request)reject(422)
  const {action}=input
  if(typeof action!=='string'||action!=='policy'&&!transitions.has(action))reject(422)
  if(actor.role!=='owner'&&(actor.role!=='editor'||action!=='withdraw'))reject(403)
  await sql('SELECT id FROM company_book WHERE id=1 FOR UPDATE')
  const [saved]=await sql('SELECT actor_id,request_hash FROM posting_events WHERE operation_id=?',request.id)
  if(saved){
    if(saved.actor_id!==actor.id)reject(404)
    if(saved.request_hash!==request.hash)conflict('duplicate')
    return {ok:true}
  }
  const [reserved]=await sql(`SELECT 1 FROM posting_documents WHERE operation_id=?
    UNION ALL SELECT 1 FROM operation_receipts WHERE operation_id=?
    UNION ALL SELECT 1 FROM cancelled_operations WHERE operation_id=? LIMIT 1`,request.id,request.id,request.id)
  if(reserved)conflict('duplicate')
  let member:number, mode:Mode
  let document:number|null=null,previous:Mode|null=null,reason:string|null=null
  if(action==='policy'){
    only(input,['operationId','action','member','mode','previous'])
    member=number(input.member)
    if(member===actor.id)reject(403)
    if(!isMode(input.mode)||!isMode(input.previous))reject(422)
    const target=await activeEditor(sql,member)
    previous=await postingMode(sql,target)
    if(previous!==input.previous)conflict('policy')
    mode=input.mode
    if(mode===previous)reject(422)
    await sql(`INSERT INTO posting_policies(operator_id,mode) VALUES(?,?)
      ON CONFLICT(operator_id) DO UPDATE SET mode=excluded.mode`,member,mode)
  }else{
    only(input,action==='reject'?['operationId','action','number','reason']:['operationId','action','number'])
    document=number(input.number)
    const [doc]=await sql(`SELECT id,operation_id,operator_id,request_hash,command,mode,state,reference,revision
      FROM posting_documents WHERE id=? FOR UPDATE`,document)
    if(!doc||doc.mode==='direct')reject(404)
    member=number(doc.operator_id)
    if(!isMode(doc.mode))reject(500)
    mode=doc.mode
    if(action==='withdraw'){
      if(actor.id!==member)reject(404)
    }else if(actor.id===member)reject(403)
    if(action==='review'?doc.state!=='reviewing':doc.state!=='pending')conflict('decided')
    if(action==='reject'){
      if(typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>200||
          /[\u0000-\u001f\u007f]/.test(input.reason))reject(422)
      reason=input.reason.trim()
    }
    let revision=doc.revision,reference=doc.reference
    if(action==='approve'){
      // Recheck the current grant, the immutable request and all business
      // conditions. The original submitter owns the resulting ledger receipt.
      const submitter=await activeEditor(sql,member)
      const command=object(doc.command)
      const original=prepare(command,true)
      if(!original||original.id!==doc.operation_id||original.hash!==doc.request_hash)reject(500)
      checkDocument(command,mode)
      checkWriteAccess(submitter,command)
      const result=await execute(sql,submitter,command)
      if(!result.row||result.operationId!==original.id)reject(500)
      revision=result.revision
      reference=result.row.id
      await recordReceipt(sql,submitter,original,{...result,ticket:{number:document,mode,state:'approved'}})
    }else if(action==='review'){
      const [entry]=await sql('SELECT voided FROM entry_facts WHERE reference=?',reference)
      if(!entry||entry.voided)conflict('voided')
    }
    await sql('UPDATE posting_documents SET state=?,revision=?,reference=? WHERE id=?',
      transitions.get(action),revision,reference,document)
  }
  await sql(`INSERT INTO posting_events(operation_id,request_hash,actor_id,member_id,action,document_id,mode,previous,reason)
    VALUES(?,?,?,?,?,?,?,?,?)`,request.id,request.hash,actor.id,member,action,document,mode,previous,reason)
  return {ok:true}
}

const list=/^\/api\/workflow(?:\/(open|history)\/(0|[1-9]\d{0,9}))?$/
export function workflowPath(url:string){return list.test(url)}

// The preview is never accepted from the caller. Approval still repeats the
// checks inside the write transaction, using the immutable submitted command.
function impact(doc:Dict,input:Dict,entry:Dict,current:BusinessSnapshot|undefined){
  if(doc.state!=='pending')return {}
  if(!current)reject(500)
  if(doc.eligible!==true)return {blocked:'member'}
  const payment=input.action==='payment'
  const settled=Number(doc.settled)
  if(payment&&(doc.settled==null||!Number.isSafeInteger(settled)||settled<0||
      !Number.isSafeInteger(doc.changes)||Number(doc.changes)<1))reject(500)
  try{
    checkConditions(current,input,payment?{entry,voided:doc.voided===true,changes:Number(doc.changes),settled}:undefined)
  }catch(error){
    if(error instanceof BusinessConflict)return {blocked:error.issue,remaining:error.remaining}
    throw error
  }
  const debit=object(input.scope).debit
  if(!payment&&debit!==undefined){
    const afterDebit=Number(debit)-Number(input.w)
    if(!Number.isSafeInteger(afterDebit))reject(500)
    return {afterDebit}
  }
  if(payment&&entry.total!=null){
    const afterDue=Number(entry.total)-settled-Number(object(input.payment).amount)
    if(!Number.isSafeInteger(afterDue)||entry.t===5&&afterDue<0)reject(500)
    return {afterDue}
  }
  return {}
}

function summary(doc:Dict,owner:boolean,current?:BusinessSnapshot){
  const input=object(doc.command)
  const entry=input.action==='create'?input:object(doc.original)
  const payment=input.action==='payment'?object(input.payment):undefined
  let total=entry.total
  if(input.price!=null&&!input.manual){
    total=tradeTotal(Number(input.w),Number(input.price))
  }
  const details={
    ...impact(doc,input,entry,current),
    action:input.action,t:entry.t,names:object(input.scope).names,d:payment?.time??entry.d,
    w:entry.w,note:entry.note||'',price:entry.price,material:entry.material,direct:entry.direct===true,
    total:total??null,amount:payment?.amount,handledBy:payment?.by,
    method:payment&&(entry.t===5?payment.to:payment.method??'银行转账'),
    ...(owner&&payment&&entry.t===0&&!payment.method?{from:payment.from,to:payment.to}:{})
  }
  return {number:doc.id,member:doc.username,mode:doc.mode,state:doc.state,reference:doc.reference,
    voided:doc.voided===true,submitted:doc.submitted,decided:doc.decided,by:doc.actor,reason:doc.reason,...details}
}

export async function worklist(sql:Sql,actor:Actor,url:string){
  if(!sql.workflow)reject(404)
  if(actor.role!=='owner'&&actor.role!=='editor')reject(403)
  const match=list.exec(url)
  if(!match)reject(404)
  const history=match[1]==='history',before=Number(match[2]??0)
  if(before>2147483647)reject(422)
  const owner=actor.role==='owner'
  const members=owner&&!before?await sql(`SELECT o.id,o.username,coalesce(p.mode,'direct') AS mode
    FROM operators o JOIN operator_access a ON a.operator_id=o.id
    LEFT JOIN posting_policies p ON p.operator_id=o.id WHERE o.enabled AND a.role='editor' ORDER BY o.id`):[]
  const rows=await sql(`SELECT d.id,d.mode,d.state,d.reference,d.command,o.username,f.voided,
      (o.enabled AND a.role='editor') AS eligible,f.paid::text AS settled,
      CASE WHEN d.state='pending' AND d.command->>'action'='payment'
        THEN jsonb_array_length(x.document->'logs') END AS changes,
      to_char(d.submitted AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS submitted,
      to_char(e.recorded AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS decided,
      r.username AS actor,e.reason,
      CASE WHEN d.command->>'action'='payment' THEN x.document - 'logs' - 'pays' - 'files' END AS original
    FROM posting_documents d JOIN operators o ON o.id=d.operator_id
    LEFT JOIN operator_access a ON a.operator_id=o.id
    LEFT JOIN posting_events e ON e.document_id=d.id LEFT JOIN operators r ON r.id=e.actor_id
    LEFT JOIN entry_facts f ON f.reference=d.reference LEFT JOIN entries x ON x.seq=f.seq
    WHERE (?::boolean OR d.operator_id=?) AND d.mode<>'direct'
      AND (?::integer=0 OR d.id<?)
      AND (?::boolean OR d.state='pending' OR (d.state='reviewing' AND NOT f.voided))
    ORDER BY d.id DESC LIMIT 41`,owner,actor.id,before,before,history)
  const visible=rows.slice(0,40)
  let current:BusinessSnapshot|undefined
  if(visible.some(d=>d.state==='pending')){
    const [snapshot]=await sql('SELECT directory,balances FROM company_book WHERE id=1')
    if(!snapshot||!Array.isArray(snapshot.balances))reject(500)
    current={directory:object(snapshot.directory) as BusinessSnapshot['directory'],balances:snapshot.balances}
  }
  const items=visible.map(row=>summary(row,owner,current))
  return {mode:await postingMode(sql,actor),manager:owner,members,items,
    next:rows.length>40?items.at(-1)?.number:null}
}
