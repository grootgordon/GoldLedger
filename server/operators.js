import { actions, badge, box, button, closeDecision, confirmAction, detail, field, group, h, input,
  mark, note, pairs, primary, select, submit, submitForm, text, title } from '../src/enterprise/ui.mjs'
import { roles, clock } from '../src/enterprise/domain.mjs'

const root=document.getElementById('admin')
let current=null
const grants=[['viewer','只读'],['editor','记账'],['owner','管理账本']]
const privilege={
  viewer:'可以查账和看汇总，不可看原图、导出或记账。',
  editor:'可以记账、登记收付、查看和补充原图、新增零期初档案。不可作废或导出。',
  owner:'可管理账本、导出、作废、设置期初、邀请和撤销设备。请只授给负责管理的人。',
  legacy:'保留此前的业务权限，不能给新设备发加入码。'
}
const meaning={
  login:'登录',logout:'退出',password:'本人修改密码',reset:'管理端重设密码',
  enable:'恢复使用',disable:'停用',cancel:'取消加入码',join:'设备加入',revoke:'撤销设备',recover:'恢复核验'
}
const policy=5*60_000
const plainError=error=>({
  401:'管理密钥无效或已更换。',400:'请核对用户名、密码或角色。',
  403:'此身份不支持该操作。',404:'没有找到记录，请刷新后核对。',409:'记录有冲突，请核对名称或刷新后再试。',
  429:'操作较多，请稍后再试。'
})[error.status]||'无法确认操作结果，请恢复连接后刷新核对。'

function exit(message=''){
  current?.clear()
  current=null
  closeDecision()
  root.className='gate'
  if(location.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(location.hostname)){
    root.replaceChildren(title('请从安全的管理入口访问。'))
    return
  }
  const key=input('adminKey',{type:'password',maxLength:128})
  const state=h('div',{role:'status',hidden:!message,class:'warning'},message)
  const form=submitForm(async()=>{
    if(form.inert||current)return
    const secret=key.value.trim()
    key.value=''
    if(!/^[A-Za-z0-9_-]{32,128}$/.test(secret)){
      state.textContent='请填写完整的管理密钥。'
      state.hidden=false
      return
    }
    const next=new ConsoleAccess(secret)
    current=next
    form.inert=true
    state.hidden=false
    state.textContent='正在核对管理权限…'
    try{await next.read()}
    catch(error){if(current===next)exit(plainError(error))}
  },field('管理密钥',key),submit('进入控制台'))
  root.replaceChildren(mark(),box(h('h1',{},'企业管理'),text(location.host,'domain'),
    note('仅在受信任的管理设备上使用。日常查账请回到联网版。'),form,state),
    note('管理密钥只在当前页面使用。切到后台或闲置 5 分钟会自动退出。'))
}

class ConsoleAccess{
  constructor(key){
    this.key=key
    this.requests=new Set()
    this.busy=false
    this.guards=false
    this.members=[]
    this.timer=null
    this.keep()
  }
  get live(){return current===this}
  keep(){
    clearTimeout(this.timer)
    this.timer=setTimeout(()=>{if(this.live)exit('闲置已满 5 分钟，请重新进入。')},policy)
  }
  clear(){
    this.key=''
    this.members=[]
    for(const c of this.requests)c.abort()
    this.requests.clear()
    clearTimeout(this.timer)
    root.replaceChildren()
  }
  async api(path,body){
    if(!this.live)throw Error()
    const ctrl=new AbortController()
    this.requests.add(ctrl)
    const timer=setTimeout(()=>ctrl.abort(),15000)
    try{
      const result=await fetch('/api/admin/'+path,{
        method:body?'POST':'GET',cache:'no-store',redirect:'error',credentials:'omit',signal:ctrl.signal,
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+this.key},
        referrerPolicy:'no-referrer',body:body&&JSON.stringify(body)
      })
      if(!result.ok)throw Object.assign(Error(),{status:result.status})
      return await result.json()
    }finally{clearTimeout(timer);this.requests.delete(ctrl)}
  }
  async run(label,work){
    if(!this.live||this.busy)return
    this.busy=true
    this.content.inert=true
    this.say(label)
    try{await work()}
    catch(e){
      if(!this.live)return
      if(e.status===401)return exit(plainError(e))
      this.say(plainError(e),true)
    }finally{
      this.busy=false
      this.content.inert=false
    }
  }
  say(message,warning=false){
    if(!this.live)return
    this.status.hidden=!message
    this.status.textContent=message
    this.status.className=warning?'warning':'success'
    if(message&&this.status.getBoundingClientRect().bottom<0)this.status.scrollIntoView({block:'center'})
  }
  async read(message=''){
    const {users,roles}=await this.api('operators')
    if(!this.live)return
    this.members=users
    this.guards=roles===true
    const count=users.filter(u=>u.enabled).length
    const owner=users.some(u=>u.enabled&&u.role==='owner')
    this.status=h('div',{role:'status',hidden:true,id:'admin-status'})
    this.list=group()
    const create=primary(users.length?'新增账号':'建立第一个账号',()=>this.create())
    const panel=box(h('div',{class:'line'},title('成员与设备'),badge('使用中 '+count+' / '+users.length)),
      this.guards&&!owner&&text('还没有可管理账本的成员。请先创建一个有管理权限的密码账号。','attention'),
      !this.guards&&text('服务尚未支持分级权限。请先升级，旧账号仍有全部业务权限。','attention'),
      actions(create,button('刷新列表',()=>this.run('正在刷新…',()=>this.read('已刷新成员。'))),
        this.guards&&button('查看安全记录',()=>this.audit())),this.list)
    this.content=group(panel)
    this.default=panel
    root.className='console'
    root.replaceChildren(h('header',{},mark(),h('h1',{},'企业管理'),button('退出管理',()=>exit('已退出管理。'),'outline-risk')),
      note(location.host+' · 仅管理身份和安全记录。离开本页时自动退出。'),this.status,this.content)
    this.draw()
    this.say(message)
  }
  draw(){
    const cards=this.members.map(user=>{
      const {username,enabled,paired,role}=user
      return h('article',{class:'profile'},h('div',{class:'line'},
        title(username),badge(enabled?'使用中':'已停用',enabled?'':'void')),
        text((this.guards?roles[role]+' · ':'')+(paired?'加入码设备':'密码账号')),
        actions(this.guards&&button('调整权限',()=>this.permission(user)),
          this.guards&&!paired&&button('重设密码',()=>this.reset(user)),
          button(enabled?'停用':'恢复使用',()=>this.toggle(user),enabled?'outline-risk':'')))
    })
    this.list.replaceChildren(...(cards.length?cards:[note('还没有成员。')]))
  }
  restore(){
    this.say('')
    this.content.replaceChildren(this.default)
  }
  editor(name,save,main,label){
    this.say('')
    this.content.replaceChildren(box(title(name),submitForm(save,main,
      actions(button('返回列表',()=>this.restore()),submit(label)))))
    this.content.scrollIntoView({block:'start'})
  }
  grant(value='viewer',paired=false){
    const fieldNode=select('role',paired?grants.slice(0,2):grants,value)
    const help=note(privilege[value])
    fieldNode.onchange=()=>{help.textContent=privilege[fieldNode.value]}
    return {control:fieldNode,node:group(field('权限',fieldNode),help)}
  }
  passwords(){
    const first=input('firstPassword',{type:'password',maxLength:256})
    const repeat=input('repeatPassword',{type:'password',maxLength:256})
    const check=()=>{
      if(first.value.length<12||!first.value.trim()){
        this.say('请填写 12 至 256 个字符的密码。',true)
        first.focus()
      }else if(first.value!==repeat.value){
        this.say('两次密码不同，请核对。',true)
        repeat.focus()
      }else return first.value
    }
    return {node:pairs(field('新密码',first,'至少 12 个字符'),field('再次输入新密码',repeat)),check,
      clean:()=>{first.value=repeat.value=''}}
  }

  create(){
    const username=input('username',{maxLength:48})
    const access=this.grant(this.members.some(u=>u.enabled&&u.role==='owner')?'viewer':'owner')
    const pass=this.passwords()
    const save=async()=>{
      const name=username.value.trim()
      if(!/^[-_.\p{L}\p{N}]{1,48}$/u.test(name)){
        this.say('请用文字、数字、短横线、点或下划线填写账号。',true)
        return username.focus()
      }
      const password=pass.check()
      if(!password)return
      const role=access.control.value
      if(!await confirmAction('新增密码账号',group(title(name),text(this.guards?roles[role]:'全部业务权限'),
        note(this.guards?privilege[role]:'升级服务后可调整权限。')),'确认新增','返回修改',false)||!this.live)return
      pass.clean()
      this.run('正在新增…',async()=>{
        await this.api('operators',{username:name,password,...this.guards&&{role}})
        await this.read('已新增「'+name+'」。请在受信任的设备上登录。')
      })
    }
    this.editor('新增密码账号',save,group(field('账号',username,'1 至 48 个字符，避免使用个人信息。'),
      this.guards&&access.node,pass.node),'核对新账号')
  }
  permission(user){
    const {id,role,username,paired}=user
    const access=this.grant(role==='legacy'?'viewer':role,paired)
    const save=async()=>{
      const next=access.control.value
      if(role===next)return this.say('权限没有变化。')
      if(!await confirmAction('调整「'+username+'」的权限',group(
        title(roles[role]+' → '+roles[next]),text(privilege[next]),this.warning(user)),'确认调整')||!this.live)return
      this.run('正在调整…',async()=>{
        await this.api('role',{id,role:next})
        await this.read('「'+username+'」权限已改为'+roles[next]+'。')
      })
    }
    this.editor('调整「'+username+'」的权限',save,group(note('当前权限为'+roles[role]+'。'),
      role==='legacy'&&text('变更后，无法再选择原有成员权限。','attention'),access.node),'核对权限')
  }
  warning(user){
    const last=user.enabled&&user.role==='owner'&&!this.members.some(u=>u.id!==user.id&&u.enabled&&u.role==='owner')
    return group(text('此成员的登录和相关加入码会立即失效。已保存的账目会保留。'),
      user.paired&&note('如需继续使用，请由管理账本的成员重新发码。'),
      last&&text('这是最后一个可管理账本的账号。请确保仍能通过控制台恢复管理权限。','attention'))
  }
  reset(user){
    const pass=this.passwords()
    const save=async()=>{
      const password=pass.check()
      if(!password)return
      if(!await confirmAction('重设「'+user.username+'」的密码',this.warning(user),'确认重设')||!this.live)return
      pass.clean()
      this.run('正在重设…',async()=>{
        await this.api('reset',{id:user.id,password})
        await this.read('「'+user.username+'」的密码已重设。')
      })
    }
    this.editor('重设「'+user.username+'」的密码',save,pass.node,'核对新密码')
  }
  async toggle(user){
    const label=user.enabled?'停用':'恢复使用'
    if(!await confirmAction(label+'「'+user.username+'」',group(
      text(this.guards?roles[user.role]:'全部业务权限'),this.warning(user)),'确认'+label,'取消',user.enabled)||!this.live)return
    this.run('正在更新…',async()=>{
      await this.api('access',{id:user.id,enabled:!user.enabled})
      await this.read('「'+user.username+'」已'+label+'。')
    })
  }
  audit(){
    this.run('正在读取安全记录…',async()=>{
      const {events}=await this.api('audit')
      if(!this.live)return
      const names=new Map(this.members.map(u=>[u.id,u.username]))
      const who=id=>id==null?'管理端':names.get(id)||'成员 #'+id
      const activities=events.map(({actor,subject,action,recorded})=>{
        const [type,role]=action.split('.')
        const verb=({role:'调整为',invite:'发放加入码',create:'创建成员'})[type]
        const label=meaning[type]||(verb&&roles[role]?verb+' · '+roles[role]:'安全事件')
        return h('article',{class:'profile'},title(label),detail(
          ['时间（北京时间）',clock(Date.parse(recorded)).replace('T',' ')],
          ['操作方',who(actor)],['涉及成员',who(subject)]))
      })
      this.content.replaceChildren(box(title('安全记录'),note('最近 100 条，按发生时间从新到旧。'),
        button('返回列表',()=>this.restore()),activities.length?activities:note('还没有安全记录。')))
      this.say('')
      this.content.scrollIntoView({block:'start'})
    })
  }
}

for(const type of ['pointerdown','keydown']){
  document.addEventListener(type,event=>{if(event.isTrusted)current?.keep()},{passive:true})
}
window.addEventListener('pagehide',()=>exit())
document.addEventListener('visibilitychange',()=>{if(document.hidden)exit('已离开管理页面，请重新进入。')})
exit()
