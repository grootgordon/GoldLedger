// The server chooses the book. No client-provided operator, balance, sequence,
// journal or asset ID is accepted as a write.
export function serviceOrigin(value,desktop=false){
  let raw=value.trim().replace(/\/$/,'')
  if(!raw.includes('://'))raw='https://'+raw
  if(!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(raw)&&!(desktop&&/^http:\/\/127\.0\.0\.1:\d+$/.test(raw)))
    throw Error('请填写 HTTPS 域名，可含端口，不含路径、账号或参数。')
  return new URL(raw).origin
}

export function remoteService(origin){
  async function request(path,token,body){
    const controller=new AbortController()
    const timer=setTimeout(()=>controller.abort(),path==='ledger'||path.startsWith('originals/')?45000:10000)
    try{
      const response=await fetch(origin+'/api/'+path,{
        method:body?'POST':'GET',signal:controller.signal,body:body&&JSON.stringify(body),
        headers:{'Content-Type':'application/json',...(token&&{Authorization:'Bearer '+token})},
        credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'
      })
      if(!response.ok){
        const messages={400:'请检查账号和密码格式。',401:path==='login'?'用户名或密码错误，或账号已停用。':'登录已失效，请退出后重新登录。',
          409:'conflict',413:'单次提交超过限制，请分批上传图片。',422:'服务端未接受本次操作，请核对单据、档案和金额。',429:'尝试过于频繁，请稍后重试。'}
        throw Object.assign(Error(messages[response.status]||'服务不可用。'),{status:response.status})
      }
      return await response.json()
    }finally{clearTimeout(timer)}
  }
  function session(token){
    if(!/^[a-f0-9]{64}$/.test(token))throw Error('不支持此服务，请检查地址。')
    const call=(path,body)=>request(path,token,body)
    return {
      origin,token,
      logout:()=>call('logout',{}),
      head:()=>call('revision'),
      read:()=>call('ledger'),
      async getImage(file){
        const {bytes}=await call('originals/'+file.asset)
        if(bytes?.length!==file.chars||!/^data:image\/(png|jpeg|webp);base64,/.test(bytes))throw Error('原图读取失败')
        return bytes
      },
      async submit(revision,command){
        const result=await call('ledger',{...command,revision})
        if(result.revision!==revision+1||!Array.isArray(result.balances))throw Error('服务端版本异常。')
        return result
      }
    }
  }
  return {session,async login(username,password){
    const {token}=await request('login',null,{username,password})
    return session(token)
  }}
}

export async function commandFor(row,previous,encode,manual){
  if(!previous){
    const {t,a,b,d,w,price,total,buyer,direct,note,material}=row
    return {action:'create',t,a,b,d,w,price,total,buyer,direct,note,material,manual}
  }
  const reference=previous.id
  if(row.voided)return {action:'void',reference,reason:row.voided}
  if(row.pays.length>previous.pays.length)return {action:'payment',reference,payment:row.pays.at(-1)}
  const payment=row.pays.findIndex((p,i)=>p.files.length>previous.pays[i].files.length)
  const fresh=(payment<0?row:row.pays[payment]).files.filter(f=>f.blob)
  const files=[]
  for(const {type,src,note,blob} of fresh)files.push({type,src,note,bytes:await encode(blob)})
  return {action:'attach',reference,payment,files}
}
