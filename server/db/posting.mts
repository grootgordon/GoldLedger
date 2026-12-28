import {randomBytes} from 'node:crypto'
import {reject,type Dict,type Sql} from './access.mts'
import {businessBasis} from './business.mts'
import {advanceTotals,checkWeightTotal} from './totals.mts'
import {saveOriginal,verifyProofs} from './proofs.mts'
import {addPayment,applyWeight,check,createEntry,text,weight,type Directory,type Entry,type State} from './trade.mts'
import type {Execute} from './workflow.mts'

export type Portable={validateBook:(book:unknown)=>void,partSize:number}
const kinds=['采购','转存','存入','取出','兑换','销售','自用']
const clock=()=>new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,16)
const json=JSON.stringify

function fields(value:unknown):Dict{
  check(value&&typeof value==='object'&&!Array.isArray(value))
  return value as Dict
}

function updateDirectory(state:State,cmd:Dict,actor:string,time:string,portable:Portable){
  const old=state.directory
  const {names,profiles,archived,links,labels,cardOrder}=fields(cmd.directory)
  const opening=cmd.opening
  check(Array.isArray(names)&&Array.isArray(labels)&&[...names,...labels].every(n=>n===null||text(n,48)))
  check(Array.isArray(opening)&&opening.every(weight)&&Array.isArray(profiles)&&Array.isArray(archived))
  const candidate={names,profiles,archived,links,labels,legacyBuyers:[],log:old.log,...(cardOrder===undefined?{}:{cardOrder})}
  // The portable validator also checks link targets, stock flags and the
  // optional card permutation. Apply the extra online history rules below.
  try{portable.validateBook({directory:candidate,opening,rows:[],images:{}})}catch{check(false)}
  const dir=candidate as Directory
  check(names.length>=old.names.length&&names.length<=old.names.length+1&&labels.length>=old.labels.length)
  for(const list of [dir.names,dir.labels]){
    const normalized=list.flatMap(n=>n?[n.trim().normalize('NFKC').toLowerCase()]:[])
    check(new Set(normalized).size===normalized.length)
  }
  for(const [i,l] of old.labels.entries())if(l===null)check(labels[i]===null)
  const changes:string[]=[]
  let changedNames=0
  for(const [i,name] of dir.names.entries()){
    const previous=old.names[i],profile=dir.profiles[i],before=old.profiles[i]
    check(!previous||name||!state.opening[i])
    if(previous===null)check(name===null)
    if(previous&&name){
      check(profile&&before&&(profile.type==='本店')===(before.type==='本店')&&(!before.stock||profile.stock))
    }
    if(profile)dir.profiles[i]={type:profile.type,stock:profile.stock}
    if(!name)check(opening[i]===0)
    if(i<state.opening.length||state.entries)check(opening[i]===(state.opening[i]??0))
    if(previous!==name){
      check(++changedNames===1)
      changes.push('#'+(i+1)+' '+(previous||'空')+' → '+(name||'删除'))
    }
    if(archived.includes(i)!==old.archived.includes(i))changes.push((archived.includes(i)?'停用 ':'恢复 ')+name)
  }
  dir.log.push(time+' · '+actor+' · '+(changes.join('、')||'更新档案、标签或排序'))
  state.directory=dir
  if(names.length>state.opening.length){
    state.opening.push(opening[opening.length-1])
    state.balances.push(opening[opening.length-1])
  }
}

async function attach(sql:Sql,row:Entry,cmd:Dict,who:string,time:string,partSize:number){
  const {payment,files}=cmd
  check(typeof payment==='number'&&Number.isInteger(payment)&&payment>=-1&&Array.isArray(files)&&files.length>0&&files.length<=9)
  const target=payment===-1?row:row.pays[payment]
  check(target)
  const pictures=await verifyProofs(files)
  for(const [i,picture] of pictures.entries()){
    const {type,src,note=''}=fields(files[i])
    check(text(type,32)&&text(src,32)&&text(note,120,true))
    const asset=randomBytes(16).toString('hex'),chars=picture.bytes.length
    await saveOriginal(sql,asset,row.i,picture)
    target.files.push({asset,who,time,type,src,note,chars,parts:Math.ceil(chars/partSize)})
  }
  return pictures.length
}

// The transaction supplies the locked row when the receipt lookup already
// took this lock. Legacy full-revision commands keep their original contract.
export function makeExecutor(portable:Portable):Execute {
  return async function execute(sql,operator,cmd,preview=false,locked){
    if(preview)check(cmd.action==='create'||cmd.action==='payment')
    const book=locked??(await sql('SELECT * FROM company_book WHERE id=1 FOR UPDATE'))[0]
    if(!book||!Array.isArray(book.balances)||!Array.isArray(book.opening)||!book.directory)reject(500)
    const state=book as State
    const scoped=cmd?.scope!==undefined
    const action=cmd?.action
    if(scoped)check(sql.reporting&&typeof action==='string'&&['create','payment','attach','void'].includes(action))
    else if(state.revision!==cmd?.revision)reject(409)
    check(typeof action==='string')
    const actor=operator.username,time=clock()
    let row:Entry|undefined,evidence:ReturnType<typeof businessBasis>|undefined
    if(action==='directory'){
      updateDirectory(state,cmd,actor,time,portable)
      if(state.entries&&state.directory.names.includes(null)){
        const removed=state.directory.names.flatMap((v,i)=>v===null?[i]:[])
        const refs=await sql("SELECT 1 FROM entries WHERE (document->>'a')::integer=ANY(?::integer[]) "+
          "OR (document->>'b')::integer=ANY(?::integer[]) OR (document->>'buyer')::integer=ANY(?::integer[]) LIMIT 1",
          removed,removed,removed)
        check(!refs.length)
      }
    }else if(action==='opening'){
      check(!state.entries&&Array.isArray(cmd.opening)&&cmd.opening.length===state.opening.length)
      check(cmd.opening.every((v,i)=>weight(v)&&(!v||state.directory.profiles[i]?.stock)))
      state.balances=state.opening=cmd.opening
    }else{
      let description:string
      if(action==='create'){
        if(scoped)evidence=businessBasis(state,cmd)
        row=createEntry(state,cmd,time)
        applyWeight(state.balances,row,1)
        description='登记'+(row.direct?'直送采购':kinds[row.t])+' '+(row.w/1000).toFixed(3)+' 克'
      }else{
        check(text(cmd.reference,64))
        const [original]=await sql('SELECT document FROM entries WHERE reference=? FOR UPDATE',cmd.reference)
        row=original?.document as Entry|undefined
        if(scoped)evidence=businessBasis(state,cmd,row)
        check(row&&!row.voided)
        if(action==='void'){
          check(text(cmd.reason,200))
          row.voided=cmd.reason
          applyWeight(state.balances,row,-1)
          description='作废单据 · '+cmd.reason
        }else if(action==='payment'){
          addPayment(row,fields(cmd.payment),state.directory,time)
          description='登记第 '+row.pays.length+' 笔'+(row.t===5?'收款':'打款')
        }else if(action==='attach'){
          const count=await attach(sql,row,cmd,actor,time,portable.partSize)
          description='添加凭证 '+count+' 张'
        }else check(false)
      }
      if(preview){
        // Only this transaction's in-memory copy has changed. Do not reserve
        // an official number, update projections or post money during review.
        checkWeightTotal(state.balances)
        return {revision:state.revision,balances:[]}
      }
      row.logs.unshift([actor,time,description])
      if(action==='create')await sql('INSERT INTO entries VALUES(?,?,?)',row.i,row.id,json(row))
      else await sql('UPDATE entries SET document=? WHERE seq=?',json(row),row.i)
    }
    checkWeightTotal(state.balances)
    const revision=state.revision+1
    // Keep unrelated JSON values intact. A large directory includes its
    // history, and serializing it again would extend every writer's lock.
    if(action==='directory'){
      await sql('UPDATE company_book SET revision=?,directory=?,opening=?,balances=? WHERE id=1',
        revision,json(state.directory),json(state.opening),json(state.balances))
    }else if(action==='opening'){
      await sql('UPDATE company_book SET revision=?,opening=?,balances=? WHERE id=1',
        revision,json(state.opening),json(state.balances))
    }else if(action==='create'){
      await sql('UPDATE company_book SET revision=?,entries=?,balances=? WHERE id=1',
        revision,state.entries,json(state.balances))
    }else if(action==='void'){
      await sql('UPDATE company_book SET revision=?,balances=? WHERE id=1',revision,json(state.balances))
    }else{
      // Adding a receipt image or settling money leaves the stock unchanged.
      check(action==='payment'||action==='attach')
      await sql('UPDATE company_book SET revision=? WHERE id=1',revision)
    }
    await sql('INSERT INTO ledger_events(revision,operator_id,action,reference) VALUES(?,?,?,?)',revision,operator.id,action,row?.id??null)
    if(sql.facts)await advanceTotals(sql,revision,state.entries,action,row)
    return {revision,row,balances:state.balances,...evidence,...(!row&&{directory:state.directory,opening:state.opening})}
  }
}

export async function snapshot(sql:Sql,username:string){
  const [state]=await sql('SELECT revision,opening,balances,directory FROM company_book WHERE id=1 FOR SHARE')
  const documents=await (sql.readEntries?sql.readEntries():sql('SELECT document FROM entries ORDER BY seq'))
  const rows=documents.map(r=>r.document)
  return {...state,rows,username}
}
