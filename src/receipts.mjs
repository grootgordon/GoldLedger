// Match the returned effect to this operation. The idempotency ID is only an
// address for the receipt. A matching version alone does not establish a save.
const safe=Number.isSafeInteger
const list=Array.isArray
const checked=value=>{
  if(!value)throw Object.assign(Error('保存回执与这次操作不符，请先核对。'),{unconfirmed:true})
}
const same=(left,right)=>{
  if(left===right)return true
  if(!left||!right||typeof left!=='object'||typeof right!=='object'||list(left)!==list(right))return false
  return Object.keys(left).length===Object.keys(right).length&&Object.keys(left).every(key=>
    Object.hasOwn(right,key)&&same(left[key],right[key]))
}
const fields=(row,expected,keys)=>keys.every(key=>(row[key]??null)===(expected[key]??null))
const fixed=['id','i','t','a','b','buyer','direct','d','w','price','material','total','note']
const directoryKeys=['names','profiles','archived','links','labels','cardOrder']

export function snapshotForReceipt(book){
  if(!list(book.balances))return null
  return {
    balances:book.balances.slice(),revision:book.revision,entries:book.entries,role:book.role,
    work:book.postingMode?book.postingMode+'.'+Number(book.workOpen):undefined,
    rows:new Map(book.rows.map(row=>[row.id,row]))
  }
}

export function receiptGuard(content,latest,detail,operationId,observed){
  const cmd=JSON.parse(content)
  const {action,reference}=cmd
  const revision=cmd.scope?observed:cmd.revision
  const base=latest?.revision===revision?latest:null
  const original=detail?.revision===revision&&detail?.row?.id===reference?detail.row:base?.rows.get(reference)
  // The original JSON is kept separately until this operation is reconciled.
  // Only metadata from uploaded images is needed here.
  if(action==='attach'&&list(cmd.files))cmd.files=cmd.files.map(f=>({
    type:f.type,src:f.src,note:f.note||'',chars:f.bytes?.length
  }))
  return result=>{
    checked(list(result?.balances)&&result.balances.every(safe))
    const ticket=result.ticket
    const mode=cmd.scope?.mode
    if(ticket||mode==='approval'||mode==='review'){
      checked(operationId&&result.operationId===operationId&&ticket&&ticket.mode===mode&&
        safe(ticket.number)&&ticket.number>0&&['create','payment'].includes(action))
      if(mode==='approval'&&ticket.state!=='approved'){
        checked(['pending','withdrawn','rejected'].includes(ticket.state)&&safe(result.revision)&&
          result.revision>=revision&&result.revision<=2147483647&&!result.row&&!result.before&&
          !result.directory&&!result.opening&&!result.summary&&result.balances.length===0)
        return result
      }
      checked(mode==='approval'&&ticket.state==='approved'||mode==='review'&&ticket.state==='reviewing')
    }
    let prior=base
    if(cmd.scope){
      prior=result.before
      checked(operationId&&result.operationId===operationId&&prior&&safe(prior.revision)&&
        prior.revision>=revision&&prior.revision<2147483647&&safe(prior.entries)&&prior.entries>=0&&
        prior.entries<=prior.revision&&list(prior.balances)&&prior.balances.length===result.balances.length&&
        prior.balances.every(safe))
      if(base&&prior.revision===base.revision)
        checked(prior.entries===base.entries&&same(prior.balances,base.balances))
      if(cmd.scope.debit!=null)checked(prior.balances[cmd.t===1?cmd.a:cmd.b]===cmd.scope.debit)
    }
    checked(result.revision===(cmd.scope?prior.revision:revision)+1)
    const {row,balances,directory,opening}=result
    let expected=prior?.balances.slice()
    if(action==='directory'||action==='opening'){
      checked(row==null&&directory&&list(directory.names)&&list(directory.profiles)&&
        list(directory.archived)&&list(directory.links)&&list(directory.labels)&&
        [directory.names,directory.profiles,directory.links,opening].every(a=>list(a)&&a.length===balances.length)&&
        same(opening,cmd.opening)&&opening.every(safe))
      if(action==='directory'){
        checked(directoryKeys.every(k=>same(directory[k]??null,cmd.directory[k]??null)))
        if(expected&&opening.length===expected.length+1)expected.push(opening.at(-1))
      }else expected=opening
    }else{
      checked(row&&typeof row.id==='string'&&/^[A-Za-z0-9-]{1,64}$/.test(row.id)&&
        safe(row.i)&&row.i>=0&&safe(row.t)&&row.t>=0&&row.t<7&&safe(row.w)&&row.w>0&&
        [row.a,row.b].every(i=>safe(i)&&i>=0&&i<balances.length)&&
        list(row.pays)&&list(row.files)&&list(row.logs)&&row.logs.length&&
        row.pays.every(p=>safe(p.amount)&&p.amount>0&&list(p.files))&&
        (row.total==null||safe(row.total)&&row.total>0)&&!directory&&!opening)
      if(action==='create'){
        let total=cmd.total??null
        if(cmd.price!=null&&!cmd.manual)total=Number((BigInt(cmd.w)*BigInt(Math.round(cmd.price*10000))+50000n)/100000n)
        checked(fields(row,{...cmd,total,note:cmd.note??''},['t','a','b','buyer','direct','d','w','price','material','total','note'])&&
          (!prior||row.i===prior.entries)&&!row.voided&&!row.files.length&&!row.pays.length)
      }else{
        checked(row.id===reference&&(!prior||row.i<prior.entries)&&
          (!cmd.scope||row.logs.length===cmd.scope.changes+1)&&
          (!original||fields(row,original,fixed)&&row.logs.length===original.logs.length+1))
        if(action==='void')checked(row.voided===cmd.reason)
        else if(action==='payment'){
          const p=row.pays.at(-1),input=cmd.payment
          checked(p&&!row.voided&&fields(p,input,['time','amount','by','method'])&&
            (!original||row.pays.length===original.pays.length+1))
          if(row.t===5)checked(p.to===input.to)
          else if(!input.method){
            if(latest?.role==='editor')checked(p.from==null&&p.to==null)
            else checked(p.from===input.from&&p.to===input.to)
          }
        }else if(action==='attach'){
          const target=r=>cmd.payment===-1?r.files:r.pays[cmd.payment]?.files
          const files=target(row)
          checked(!row.voided&&list(files)&&cmd.files.length>0&&files.length>=cmd.files.length&&
            (!original||files.length===target(original)?.length+cmd.files.length)&&
            files.slice(-cmd.files.length).every((f,i)=>/^[a-f0-9]{32}$/.test(f.asset)&&
              fields(f,cmd.files[i],['type','src','note','chars'])))
        }else checked(false)
      }
      if(expected&&(action==='create'||action==='void')){
        const w=action==='void'?-row.w:row.w
        if(row.t===1)expected[row.a]-=w
        expected[row.b]+=row.t>=3?-w:w
      }
    }
    if(expected)checked(same(expected,balances))
    return result
  }
}
