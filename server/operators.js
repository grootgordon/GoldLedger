const el=id=>document.getElementById(id)
let key=''
async function api(path,data){
  const response=await fetch('/api/admin/'+path,{method:data?'POST':'GET',
    headers:{Authorization:'Bearer '+key},body:JSON.stringify(data),credentials:'omit',redirect:'error',cache:'no-store'})
  if(!response.ok)throw Error(({401:'管理密钥无效',400:'请检查用户名和密码格式',409:'用户名已存在',429:'请稍后重试'})[response.status]||'服务不可用')
  return response.json()
}
function action(control,fn){
  const form=control.tagName==='FORM',button=form?control.querySelector('button'):control
  control.addEventListener(form?'submit':'click',async e=>{
    e.preventDefault()
    if(button.disabled)return
    button.disabled=true
    el('status').textContent=''
    try{await fn()}catch(e){el('status').textContent=e.message}
    finally{button.disabled=false}
  })
}
async function refresh(){
  const {users}=await api('operators')
  el('login').hidden=true
  document.querySelector('main').hidden=false
  el('users').replaceChildren(...users.map(({id,username,enabled})=>{
    const li=document.createElement('li'),button=document.createElement('button')
    button.textContent=enabled?'停用':'恢复'
    action(button,async()=>{
      if(enabled&&!confirm('停用此账号并撤销全部登录会话？'))return
      await api('access',{id,enabled:!enabled})
      await refresh()
    })
    li.append(username+(enabled?'':' · 已停用'),button)
    return li
  }))
  if(!users.length)el('users').textContent='尚未创建记账账号'
}
action(el('login'),async()=>{key=el('key').value.trim();el('key').value='';await refresh()})
action(el('create'),async()=>{
  await api('operators',{username:el('username').value.trim(),password:el('password').value})
  el('create').reset()
  el('status').textContent='已创建，可在联网版登录'
  await refresh()
})
el('exit').onclick=()=>location.reload()
