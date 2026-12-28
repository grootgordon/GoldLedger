import {receiptGuard,snapshotForReceipt} from './receipts.mjs'

// Transport is shared by the private web client and earlier online builds.
// A revision proves only that something changed. Only our own receipt confirms a write.
export function serviceOrigin(value,desktop=false){
  let raw=value.trim().replace(/\/$/,'')
  if(!raw.includes('://'))raw='https://'+raw
  const invalid=()=>{throw Error('请填写 HTTPS 域名，可含端口，不含路径、账号或参数。')}
  if(raw.length>270||raw.includes('..')||
    !/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(raw)&&!(desktop&&/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(raw)))invalid()
  let target
  try{target=new URL(raw)}catch{invalid()}
  if(target.port==='0'||raw.split('://')[1].split(':')[0].toLowerCase()!==target.hostname)invalid()
  return target.origin
}

const expired=()=>Object.assign(Error('登录已失效，请重新登录。'),{status:401})
const waiting=(message='上一笔结果待确认，请先核对。')=>Object.assign(Error(message),{unconfirmed:true})
const validId=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id)
const number=n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647
const newId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')
const maxPicture=10*1024*1024

async function bounded(response,limit){
  const length=Number(response.headers.get('content-length'))
  const invalid=()=>Error('服务返回的数据超过限制，请缩小范围后再试。')
  if(length>limit||!response.body){
    await response.body?.cancel()
    throw invalid()
  }
  const reader=response.body.getReader()
  const chunks=[]
  let bytes=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      bytes+=value.byteLength
      if(bytes>limit){await reader.cancel();throw invalid()}
      chunks.push(value)
    }
    return new Blob(chunks,{type:response.headers.get('content-type')||''})
  }finally{reader.releaseLock()}
}
function verifyLength(blob,file){
  if(!/^image\/(png|jpeg|webp)$/.test(blob.type)||!blob.size||blob.size>maxPicture||
      ('data:'+blob.type+';base64,').length+Math.ceil(blob.size/3)*4!==file.chars)throw Error('原图读取失败')
  return blob
}

export function remoteService(origin,transport=fetch,{requireReceipts=false}={}){
  async function request(path,token,body,requests,knownRevision,work){
    const controller=new AbortController()
    requests?.add(controller)
    const timer=setTimeout(()=>controller.abort(),path.startsWith('ledger')||path.startsWith('originals/')?45000:15000)
    try{
      const response=await transport(origin+'/api/'+path,{
        method:body?'POST':'GET',signal:controller.signal,body:body&&JSON.stringify(body),
        headers:{'Content-Type':'application/json',...(token&&{Authorization:'Bearer '+token}),
          ...(requireReceipts&&path==='ledger'&&body?.operationId&&{'GoldLedger-Return':'summary'}),
          ...(path==='revision'&&number(knownRevision)&&{'GoldLedger-Revision':String(knownRevision),
            ...(/^(direct|approval|review)\.[01]$/.test(work)&&{'GoldLedger-Work':work})})},
        credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'
      })
      if(!response.ok){
        if(response.status===409&&requireReceipts){
          let detail
          try{detail=JSON.parse(await (await bounded(response,512)).text())}catch{}
          if(typeof detail?.issue==='string')
            throw Object.assign(Error('conflict'),{status:409,issue:detail.issue,remaining:detail.remaining})
        }
        const messages={
          400:path==='login'?'请核对用户名和密码长度。':'请核对填写的内容。',
          401:path==='login'?'用户名或密码错误，或账号已停用。':path==='join'?'加入码无效或已过期，请重新核对。':'登录已失效，请重新登录。',
          403:path==='password'?'当前密码不正确，或此账号不能修改密码。':'没有这项权限，请联系管理账本的人。',
          404:path.startsWith('operations/')?'还没查到这笔的保存结果。':'没有找到记录，请核对账本地址和服务版本。',
          409:'conflict',410:'回执已过期，请核对原单和经办记录，勿重复记账。',
          413:'单次提交超过限制，请分批上传图片。',422:'服务端未接受本次操作，请核对单据、档案和金额。',
          429:'操作较多，请稍后再试。'
        }
        throw Object.assign(Error(messages[response.status]||'服务暂时不可用。'),{status:response.status})
      }
      if(path.endsWith('/bytes'))return await bounded(response,maxPicture)
      if(requireReceipts){
        if(!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||''))throw Error('响应格式不符。')
        const data=await bounded(response,16*1024*1024)
        return JSON.parse(await data.text())
      }
      return await response.json()
    }finally{
      clearTimeout(timer)
      requests?.delete(controller)
    }
  }
  function session(token){
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw Error('不支持此服务，请检查地址。')
    const requests=new Set()
    let receipts=false,pending=null,busy=false,expiredHandler,latest,detail
    function dispose(revoked=false){
      if(!token)return
      token=''
      for(const ctrl of requests)ctrl.abort()
      requests.clear()
      pending=null
      latest=detail=null
      const handler=expiredHandler
      expiredHandler=null
      if(revoked)handler?.()
    }
    async function call(path,body,knownRevision){
      if(!token)throw expired()
      try{
        const result=await request(path,token,body,requests,knownRevision,latest?.work)
        if(!token)throw expired()
        return result
      }catch(error){
        if(error?.status===401)dispose(path!=='logout')
        if(!token)throw expired()
        throw error
      }
    }
    async function lookup(id){
      if(!validId(id))throw Error('核对标识无效。')
      return call('operations/'+id)
    }
    function checkPage(page,end,limit,version,total){
      const start=Math.max(0,end-limit)
      if(!number(end)||!number(version)||page.revision!==version||page.entries!==total||page.before!==start||
        !Array.isArray(page.rows)||page.rows.length!==end-start||page.rows.some((r,i)=>r?.i!==start+i))
        throw Error('流水分页不连续，请刷新账本。')
      return page
    }
    function acceptPage(page){
      checkPage(page,page.entries,50,page.revision,page.entries)
      if(page.receipts!==true&&(requireReceipts||receipts))throw Error('当前服务无法核对保存结果。')
      if(page.receipts===true)receipts=true
      if(!latest||page.revision>=latest.revision)latest=snapshotForReceipt(page)
      return page
    }
    async function summary(){
      let page
      try{page=await call('ledger/summary')}
      catch(e){
        if(e.status!==404||requireReceipts||receipts)throw e
        return call('ledger')
      }
      return acceptPage(page)
    }
    function afterSave(result){
      const page=result.summary
      if(page?.revision!==result.revision||!Array.isArray(page.balances)||
         page.balances.length!==result.balances.length||
         page.balances.some((v,i)=>v!==result.balances[i]))return summary()
      try{return acceptPage(page)}catch{return summary()}
    }
    async function older(snapshot,before,limit){
      if(!number(before)||before<1||before>snapshot.entries||!number(snapshot.revision)||
         !Number.isInteger(limit)||limit<1||limit>1000)throw Error('无效的分页参数。')
      return checkPage(await call('ledger/page/'+snapshot.revision+'/'+before+'/'+limit),
        before,limit,snapshot.revision,snapshot.entries)
    }
    async function complete(first,progress=()=>{}){
      if(!first.before)return first
      const pages=[first.rows]
      let before=first.before
      while(before){
        progress(first.entries-before)
        const page=await older(first,before,1000)
        pages.push(page.rows)
        before=page.before
      }
      progress(first.entries)
      return {...first,before:0,rows:pages.reverse().flat()}
    }
    function acknowledge(result){
      if(!result||pending?.result!==result)return false
      pending=null
      return true
    }
    async function pendingResult(){
      const op=pending
      if(!op)return null
      if(op.result)return op.result
      if(!op.check)op.check=(async()=>{
        try{
          const result=op.checkReceipt(await lookup(op.id))
          if(pending!==op)return null
          op.missing=false
          return op.result=result
        }catch(error){
          if(pending===op){
            if(error.status===404)op.missing=true
            if(error.status===410)op.expired=true
            if(error.status===409){
              pending=null
              throw Object.assign(Error('本次保存已停止，没有新增单据。'),{cancelled:true})
            }
          }
          throw error
        }finally{op.check=null}
      })()
      return op.check
    }
    async function stopPending(){
      const op=pending
      if(!op)return null
      if(op.result)return op.result
      if(busy||!op.missing||op.expired)throw waiting()
      busy=true
      try{
        const reply=await call('operations/'+op.id+'/resolve',{revision:op.revision})
        if(pending!==op)throw waiting()
        if(reply.state==='confirmed')return op.result=op.checkReceipt(reply.result)
        if(reply.state!=='cancelled'||reply.result!=null)throw waiting()
        pending=null
        return null
      }finally{busy=false}
    }
    async function send(op,retry){
      try{
        const result=op.checkReceipt(await call('ledger',{...JSON.parse(op.content),operationId:op.id}))
        if(pending!==op)throw waiting()
        pending=null
        return result
      }catch(error){
        if(!token)throw expired()
        // A rejection of a later retry cannot rule out an earlier in-flight commit.
        if(!retry&&[400,403,409,413,422,429].includes(error.status)){
          if(pending===op)pending=null
          throw error
        }
        if(error.status===410){op.expired=true;throw error}
        let result
        try{result=await pendingResult()}
        catch(e){
          if(e.cancelled||[401,403,410].includes(e.status))throw e
        }
        if(acknowledge(result))return result
        throw Object.assign(error,{unconfirmed:true})
      }
    }
    async function retryPending(){
      if(busy||!pending||pending.expired)throw waiting()
      busy=true
      const op=pending
      try{
        try{
          const result=await pendingResult()
          if(acknowledge(result))return result
          throw waiting()
        }catch(e){
          if(e.status!==404||pending!==op)throw e
          return await send(op,true)
        }
      }finally{busy=false}
    }
    async function submit(revision,command,inspected){
      if(!token)throw expired()
      if(requireReceipts&&!receipts)throw Error('请先核对账本服务版本。')
      if(busy)throw Error('正在保存，请稍候。')
      const body=command.scope?{...command}:{...command,revision}
      const content=JSON.stringify(body)
      if(pending){
        if(pending.content!==content)throw waiting()
        return retryPending()
      }
      busy=true
      try{
        const id=newId()
        const checkReceipt=receiptGuard(content,latest,inspected?{revision,row:inspected}:detail,id,revision)
        if(!receipts)return checkReceipt(await call('ledger',body))
        const op=pending={id,revision,content,checkReceipt}
        return await send(op,false)
      }finally{busy=false}
    }
    return {
      origin,get token(){return token},
      get pending(){return pending?{missing:!!pending.missing,expired:!!pending.expired,confirmed:!!pending.result}:null},
      onExpired(callback){expiredHandler=callback},dispose:()=>dispose(),
      summary,afterSave,older,complete,pendingResult,lookup,submit,stopPending,retryPending,acknowledge,
      async logout(){const result=await call('logout',{});dispose();return result},
      closePage(){
        if(!token)return
        // This detached request has no response handler that could restore an old session.
        try{
          transport(origin+'/api/logout',{method:'POST',body:'{}',keepalive:true,
            credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+token}}).catch(()=>{})
        }finally{dispose()}
      },
      async head(knownRevision){
        const page=await call('revision',undefined,knownRevision)
        if(!number(page?.revision)||number(knownRevision)&&page.revision<knownRevision)
          throw Error('服务版本发生变化，请联系管理员核对。')
        return number(knownRevision)&&page.revision>=knownRevision&&page.rows?acceptPage(page):{revision:page.revision}
      },
      read:()=>call('ledger'),
      async entry(revision,i){
        if(!number(revision)||!number(i))throw Error('单据序号无效。')
        const result=await call('ledger/entry/'+revision+'/'+i)
        if(result?.row?.i!==i||result.revision!==revision)throw Error('原单已变化，请重新打开。')
        detail=result
        return result.row
      },
      search:filter=>call('search',filter),
      report:range=>call('report',range),
      exportPage:range=>call('export',range),
      work:(history=false,before=0)=>call('workflow/'+(history?'history':'open')+'/'+before),
      decide:(action)=>call('workflow',{...action,operationId:newId()}),
      devices:()=>call('devices'),
      revoke:id=>call('devices/revoke',{id}),
      invite:(username,role,renew=false)=>call('invitations',{username,role,renew}),
      cancelInvite:code=>call('invitations/cancel',{code}),
      password:(password,nextPassword)=>call('password',{password,nextPassword}),
      async getOriginal(file){
        if(!validId(file?.asset)||!Number.isSafeInteger(file.chars)||file.chars<1||file.chars>14_000_000)
          throw Error('原图标识无效。')
        try{return verifyLength(await call('originals/'+file.asset+'/bytes'),file)}
        catch(error){if(error.status!==404)throw error}
        const {bytes}=await call('originals/'+file.asset)
        const match=/^data:(image\/(?:png|jpeg|webp));base64,/.exec(bytes)
        if(!match||bytes.length!==file.chars)throw Error('原图读取失败')
        return verifyLength(new Blob([Uint8Array.from(atob(bytes.slice(match[0].length)),s=>s.charCodeAt(0))],
          {type:match[1]}),file)
      },
      async getImage(file){
        if(!validId(file?.asset))throw Error('原图标识无效。')
        const {bytes}=await call('originals/'+file.asset)
        if(bytes?.length!==file.chars||!/^data:image\/(png|jpeg|webp);base64,/.test(bytes))throw Error('原图读取失败')
        return bytes
      }
    }
  }
  return {
    session,
    async login(username,password){
      const {token}=await request('login',null,{username,password,device:'Web'})
      return session(token)
    },
    async join(code){
      code=code.trim().replaceAll(' ','')
      if(!/^[0-9]{10}$/.test(code))throw Error('请填 10 位数字，开头的 0 也要填。')
      const {token}=await request('join',null,{code,device:'Web'})
      return session(token)
    }
  }
}

export async function commandFor(row,previous,encode,manual){
  if(!previous){
    const {t,a,b,d,w,price,total,buyer,direct,note,material}=row
    return {action:'create',t,a,b,d,w,price,total,buyer,direct,note,material,manual}
  }
  const reference=previous.id
  if(row.voided)return {action:'void',reference,reason:row.voided}
  if(row.pays.length>previous.pays.length)return {action:'payment',reference,payment:row.pays[row.pays.length-1]}
  const payment=row.pays.findIndex((p,i)=>p.files.length>previous.pays[i].files.length)
  const fresh=(payment<0?row:row.pays[payment]).files.filter(f=>f.blob)
  const files=[]
  for(const {type,src,note,blob} of fresh)files.push({type,src,note,bytes:await encode(blob)})
  return {action:'attach',reference,payment,files}
}
