import {object,reject,type Dict} from './access.mts'

export type BusinessReason='party'|'weight'|'changed'|'voided'|'remaining'|'policy'|'decided'|'member'|'duplicate'
export class BusinessConflict extends Error {
  readonly status=409
  readonly issue:BusinessReason
  readonly remaining?:number
  constructor(issue:BusinessReason,remaining?:number){
    super('business state changed')
    this.issue=issue
    this.remaining=remaining
  }
}
export function conflict(issue:BusinessReason,remaining?:number):never{
  throw new BusinessConflict(issue,remaining)
}

type Directory={names:(string|null)[],archived:number[],profiles:({stock:boolean}|null)[]}
type State={directory:Directory,balances:number[],revision:number,entries:number}
type Entry={t:number,a:number,b:number,buyer?:number,logs:unknown[],voided?:string,total:number|null,pays:{amount:number}[]}
export type BusinessSnapshot=Pick<State,'directory'|'balances'>
type Original={entry:Dict,changes:number,settled:number,voided:boolean}

// These conditions describe what the person actually confirmed. The sequence
// for cross-device reads does not participate in accepting a scoped command.
export function checkConditions(state:BusinessSnapshot,cmd:Dict,row?:Original):asserts cmd is Dict & {operationId:string} {
  if(cmd.revision!==undefined||typeof cmd.operationId!=='string'||!/^[a-f0-9]{32}$/.test(cmd.operationId))reject(422)
  const scope=object(cmd.scope)
  if(!['create','payment','attach','void'].includes(String(cmd.action)))reject(422)
  const checkNames=({t,a,b,buyer}:Dict,active:boolean)=>{
    if(typeof t!=='number'||!Number.isInteger(t)||t<0||t>6)reject(422)
    const ids=t===5?[a,b,buyer]:[a,b]
    const {names,archived,profiles}=state.directory
    const expected=scope.names
    if(!Array.isArray(expected)||ids.length!==expected.length)reject(422)
    ids.forEach((id,index)=>{
      if(typeof id!=='number'||!Number.isInteger(id)||id<0||typeof expected[index]!=='string')reject(422)
      if(!names[id]||names[id]!==expected[index]||active&&archived.includes(id)||!profiles[id])conflict('party')
    })
  }
  if(cmd.action==='create'){
    checkNames(cmd,true)
    const {t,a,b}=cmd
    const debit=t===1?a:Number(t)>=3?b:undefined
    if(typeof debit==='number'){
      if(!Number.isSafeInteger(scope.debit))reject(422)
      if(scope.debit!==state.balances[debit])conflict('weight')
    }else if(scope.debit!==undefined)reject(422)
  }else{
    if(!Number.isInteger(scope.changes)||Number(scope.changes)<=0)reject(422)
    if(!row||row.voided)conflict('voided')
    checkNames(row.entry,false)
    if(cmd.action==='payment'&&row.entry.t===5){
      const amount=object(cmd.payment).amount
      if(typeof row.entry.total!=='number')reject(500)
      const remaining=row.entry.total-row.settled
      if(!Number.isSafeInteger(remaining)||remaining<0)reject(500)
      if(typeof amount==='number'&&amount>remaining)conflict('remaining',remaining)
    }
    if(scope.changes!==row.changes)conflict('changed')
  }
}

export function businessBasis(state:State,cmd:Dict,row?:Entry){
  checkConditions(state,cmd,row&&{
    entry:row,voided:!!row.voided,changes:row.logs.length,
    settled:cmd.action==='payment'&&row.t===5?row.pays.reduce((sum,p)=>sum+p.amount,0):0
  })
  return {operationId:cmd.operationId,before:{revision:state.revision,entries:state.entries,balances:state.balances.slice()}}
}

export type Mode='direct'|'review'|'approval'
export function isMode(value:unknown):value is Mode {
  return value==='direct'||value==='review'||value==='approval'
}
export async function postingMode(sql:import('./access.mts').Sql,member:{id:number,role?:string}):Promise<Mode>{
  if(!sql.workflow||member.role!=='editor')return 'direct'
  const [row]=await sql('SELECT mode FROM posting_policies WHERE operator_id=?',member.id)
  if(!row)return 'direct'
  if(!isMode(row.mode))reject(500)
  return row.mode
}

export async function workflowStatus(sql:import('./access.mts').Sql,actor:{id:number,role?:string}){
  if(!sql.workflow||actor.role!=='editor'&&actor.role!=='owner')return {}
  if(actor.role==='owner'){
    const [work]=await sql(`SELECT EXISTS(
      SELECT 1 FROM posting_documents d LEFT JOIN entry_facts f ON f.reference=d.reference
      WHERE d.state='pending' OR (d.state='reviewing' AND NOT f.voided)
    ) AS active`)
    return {postingMode:'direct',workOpen:work.active===true}
  }
  const [member]=await sql('SELECT mode FROM posting_policies WHERE operator_id=?',actor.id)
  if(member&&!isMode(member.mode))reject(500)
  return {postingMode:member?.mode??'direct',workOpen:!!member}
}
