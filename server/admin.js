import {credentials,generateKey} from './cloud.mjs'
const el=id=>document.getElementById(id)
let key=''
async function request(path,data){
  const r=await fetch('/api/admin/'+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+key},body:JSON.stringify(data),redirect:'error'})
  if(!r.ok)throw Error(r.status===401?'密钥无效或服务未启用':'操作失败，请检查输入和服务状态')
  return r.json()
}
function action(button,fn){
  button.onclick=async()=>{
    el('status').textContent=''
    button.disabled=true
    try{await fn()}catch(e){el('status').textContent=e.message}
    finally{button.disabled=false}
  }
}
async function refresh(login=false){
  const {config,users}=await request('overview')
  if(login){
    el('secret').value=''
    el('gate').hidden=true
    el('logout').hidden=document.querySelector('main').hidden=false
    el('price').value=config.quote?config.quote.cents/100:''
    el('day').value=config.quote?.day||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})
    el('notice').value=config.notice
  }
  el('users').replaceChildren(...users.map(({id,copies,active})=>{
    const li=document.createElement('li'),button=document.createElement('button')
    li.textContent='账户 #'+id+' · '+copies+' 份 · '+(active?'可用':'已停用')
    button.textContent=active?'停用':'恢复'
    action(button,async()=>{await request('status',{id,active:!active});await refresh()})
    li.append(button)
    return li
  }))
}
action(el('login'),async()=>{key=el('secret').value.trim();await refresh(true)})
el('logout').onclick=()=>location.reload()
action(el('publish'),async()=>{
  const price=el('price')
  if(!price.reportValidity())return
  const quote=price.value?{day:el('day').value,cents:Math.round(price.valueAsNumber*100)}:null
  await request('config',{quote,notice:el('notice').value.trim()})
  el('status').textContent='已发布，客户端下次启动生效'
})
action(el('issue'),async()=>{
  const code=generateKey()
  const {token}=await credentials(code)
  const {id}=await request('users',{token})
  el('issued').textContent='账户 #'+id+' 的备份码 '+code
  await refresh()
})
