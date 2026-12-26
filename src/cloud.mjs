const encoder=new TextEncoder()
const hex=bytes=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
export function generateKey(){
  const bytes=crypto.getRandomValues(new Uint8Array(32))
  return 'gl1_'+btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').slice(0,43)
}
export async function credentials(secret){
  if(!/^gl1_[A-Za-z0-9_-]{43}$/.test(secret))throw Error('备份码格式错误')
  const derive=purpose=>crypto.subtle.digest('SHA-256',encoder.encode('GoldLedger/v1/'+purpose+'/'+secret))
  const token=hex(await derive('auth'))
  const key=await crypto.subtle.importKey('raw',await derive('backup'),'AES-GCM',false,['encrypt','decrypt'])
  return {
    token,
    async seal(bytes,additionalData){
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,bytes)
      const output=new Uint8Array(12+cipher.byteLength)
      output.set(iv);output.set(new Uint8Array(cipher),12)
      return output
    },
    async unseal(buffer,additionalData){
      const bytes=new Uint8Array(buffer)
      return crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData},key,bytes.slice(12))
    }
  }
}
export function cloudService(origin){
  async function request(path,token,body,binary=false){
    const controller=new AbortController()
    const timeout=setTimeout(()=>controller.abort(),token?60000:4000)
    try{
      const res=await fetch(origin+'/api/'+path,{
        headers:token?{Authorization:'Bearer '+token}:{},
        method:body?'POST':'GET',body,signal:controller.signal,
        cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'
      })
      if(res.status===409&&path.startsWith('book/'))throw Error('conflict')
      if(!res.ok)throw Error(res.status===401?'备份码无效或已停用':res.status===403?'邀请码无效、已使用或已过期':res.status===413?'文件过大':'服务暂不可用')
      return binary?await res.arrayBuffer():await res.json()
    }finally{clearTimeout(timeout)}
  }
  return {
    config:()=>request('config'),
    generateKey,
    async register(invite,secret){
      const {token}=await credentials(secret)
      return request('register',token,JSON.stringify({invite}))
    },
    async connect(secret){
      const {token,seal,unseal}=await credentials(secret)
      return {
        head:()=>request('book',token),
        publish:async(revision,bytes)=>request('book/'+revision,token,await seal(bytes,encoder.encode('book/'+(revision+1)))),
        readVersion:async revision=>unseal(await request('book/'+revision,token,null,true),encoder.encode('book/'+revision)),
        list:()=>request('backups',token),
        upload:async bytes=>request('backups',token,await seal(bytes)),
        download:async id=>unseal(await request('backups/'+id,token,null,true))
      }
    }
  }
}
