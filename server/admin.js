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
const labels={all:'云账户',enabled:'启用中',disabled:'已停用',joined:'近 7 天开通',week:'近 7 天上传',month:'近 30 天上传',never:'从未上传',stale:'超过 30 天未更新'}
const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(2)+' MiB'
const stamp=d=>d?new Date(d).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'未知'
let page=1,id='',filter='all',generation=0
async function refresh(login=false){
  const n=++generation
  const {config,users,metrics,total,limit}=await request('overview?'+new URLSearchParams({page,id,filter}))
  if(n!==generation)return
  if(login){
    el('secret').value=''
    el('gate').hidden=true
    el('logout').hidden=document.querySelector('main').hidden=false
    el('price').value=config.quote?config.quote.cents/100:''
    el('day').value=config.quote?.day||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})
    el('notice').value=config.notice
  }
  if(!users.length&&page>1){page--;return refresh()}
  el('metrics').replaceChildren(...Object.entries(labels).map(([name,title])=>{
    const b=document.createElement('button'),v=document.createElement('strong')
    b.className='metric'
    b.setAttribute('aria-pressed',String(filter===name))
    v.textContent=metrics[name==='all'?'total':name]
    b.append(title,v)
    action(b,async()=>{id=el('search').value='';filter=name;page=1;await refresh()})
    return b
  }))
  el('capacity').textContent='密文合计 '+size(metrics.bytes)+' · '+metrics.copies+' 份备份 · 含停用账户 · 时间按北京时间显示'
  el('listTitle').textContent=labels[filter]+' · '+total+' 户'
  el('page').textContent=page+' / '+Math.max(1,Math.ceil(total/limit))
  el('prev').disabled=page<=1
  el('next').disabled=page*limit>=total
  function cell(title,line){
    const span=document.createElement('span'),small=document.createElement('small')
    small.textContent=line;span.append(title,small);return span
  }
  el('users').replaceChildren(...users.map(({id,copies,active,bytes,joined,latest})=>{
    const li=document.createElement('li'),button=document.createElement('button')
    button.textContent=active?'停用':'恢复'
    action(button,async()=>{
      if(active&&!confirm('停用账户 #'+id+' 后，该账户将无法上传或恢复云备份，已有备份会保留。'))return
      await request('status',{id,active:!active});await refresh()
    })
    li.append(cell('账户 #'+id+' · '+(active?'可用':'已停用'),'开通 '+stamp(joined)),
      cell(latest?stamp(latest):'从未上传','最近备份时间'),cell(size(bytes),copies+' 份备份'),button)
    return li
  }))
  if(!users.length)el('users').textContent='没有符合条件的云账户'
}
action(el('refresh'),()=>refresh())
action(el('find'),async()=>{
  const value=el('search').value.trim()
  if(value&&!/^[1-9]\d{0,14}$/.test(value))throw Error('请输入正确的账户编号')
  id=value;page=1;await refresh()
})
action(el('reset'),async()=>{id=el('search').value='';filter='all';page=1;await refresh()})
el('search').onkeydown=e=>{if(e.key==='Enter')el('find').click()}
el('secret').onkeydown=e=>{if(e.key==='Enter')el('login').click()}
for(const [key,step] of [['prev',-1],['next',1]]){
  el(key).onclick=async()=>{
    page+=step
    el('prev').disabled=el('next').disabled=true
    try{await refresh()}catch(e){el('status').textContent=e.message}
  }
}
action(el('invite'),async()=>{
  const {invite,expires}=await request('invites',{})
  el('issued').textContent='邀请码 '+invite+' · 有效至 '+stamp(expires)
  el('clear').hidden=false
})
el('clear').onclick=()=>{el('issued').textContent='';el('clear').hidden=true}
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
  el('clear').hidden=false
  el('issued').textContent='账户 #'+id+' 的备份码 '+code
  await refresh()
})
