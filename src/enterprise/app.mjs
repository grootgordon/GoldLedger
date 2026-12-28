import { remoteService } from '../remote.mjs'
import { canWrite, cards, checkBook, clock, need, roles } from './domain.mjs'
import { h, text, note, title, box, group, actions, button, primary, submit, input, field, mark,
  busyBar, setStatus, focusInput, sayError, confirmAction, closeDecision, submitForm } from './ui.mjs'
import { home, journal, directory, detailPage } from './browse.mjs'
import { begin, addCard } from './edit.mjs'
import { workflow } from './workflow.mjs'
import { account } from './account.mjs'

const root=document.getElementById('app')
const privacy=document.getElementById('privacy')
const dialog=document.getElementById('decision')
const origin=location.origin
const service=remoteService(origin,fetch,{requireReceipts:true})
let session=null
let attempt=0
const sendBack=client=>client?.logout().catch(()=>client.dispose())

function fontButton(){
  const on=root.classList.contains('large')
  const font=button(on?'标准字':'大字',()=>{
    const large=root.classList.toggle('large')
    font.setAttribute('aria-pressed',String(large))
    font.textContent=large?'标准字':'大字'
  },'plain',{'aria-pressed':on})
  return font
}

function login(message=''){
  const current=++attempt
  const secure=location.protocol==='https:'||['localhost','127.0.0.1'].includes(location.hostname)
  document.title='打开账本 · 黄金账户'
  root.inert=false
  root.hidden=false
  privacy.hidden=true
  privacy.replaceChildren()
  document.body.classList.remove('shield')
  if(!secure){
    root.replaceChildren(h('main',{class:'gate'},mark(),box(title('请使用安全地址'),text('请核对服务地址，以 HTTPS 打开账本。'))))
    return
  }
  const alert=h('div',{role:'status',id:'login-state',hidden:!message,class:'warning'},message)
  const username=input('username',{maxLength:48,autocapitalize:'none'})
  const password=input('password',{type:'password',maxLength:256})
  const code=input('code',{type:'password',maxLength:16,inputmode:'numeric',placeholder:'10 位数字'})
  const anonymous=group(field('10 位加入码',code,'开头的 0 也要填。加入码只能使用一次，5 分钟内有效。'))
  const credentials=group(field('用户名',username),field('密码',password))
  const confirm=submit('加入账本')
  let byCode=true,loading=false,cancelled=false
  const join=button('用加入码',()=>choose(true))
  const signIn=button('用账号密码',()=>choose(false))
  function choose(mode){
    if(loading)return
    byCode=mode
    join.setAttribute('aria-pressed',String(mode))
    signIn.setAttribute('aria-pressed',String(!mode))
    anonymous.hidden=!mode
    credentials.hidden=mode
    password.value=code.value=''
    confirm.textContent=mode?'加入账本':'登录'
  }
  choose(true)
  const form=submitForm(connect,
    h('div',{class:'segmented',role:'group','aria-label':'登录方式'},join,signIn),
    anonymous,credentials,confirm)
  const cancel=button('取消连接',()=>{
    if(!loading)return
    cancelled=true
    login('已取消本次连接。'+(byCode?'若加入码已使用，请管理者在已登录设备中核对。':''))
  },'plain')
  cancel.hidden=true
  root.replaceChildren(h('main',{class:'gate'},h('div',{class:'gate-heading'},mark(),fontButton()),box(
    h('h1',{},'打开同一本账'),note('请核对账本地址'),text(location.host,'domain'),
    form,alert,cancel),note('仅此页面保持登录。离开共用电脑前，请在「我的」退出登录。'),
    note('这里不会上传或替换本机账本。')))
  async function connect(){
    if(loading||attempt!==current)return
    let client
    loading=true
    form.inert=true
    try{
      if(byCode)need(/^[0-9]{10}$/.test(code.value.replaceAll(' ','')),'请填写 10 位数字，开头的 0 也要填。','code')
      else{
        need(username.value.trim(),'请填写用户名。','username')
        need(password.value.length>=12,'密码至少需要 12 个字符。','password')
      }
      setStatus(alert,busyBar(byCode?'正在加入账本…':'正在登录…'),'working')
      cancel.hidden=false
      client=await (byCode?service.join(code.value):service.login(username.value.trim(),password.value))
      if(cancelled||attempt!==current)return
      const snapshot=checkBook(await client.summary())
      if(cancelled||attempt!==current)return
      password.value=username.value=code.value=''
      const next=new Ledger(client,snapshot)
      session=next
      next.open()
    }catch(error){
      if(attempt!==current||cancelled)return
      const msg=client&&byCode?'没有打开账本。加入码可能已使用，请管理者核对已登录设备。':sayError(error)
      setStatus(alert,msg,'warning')
      form.inert=false
      if(error.input)form.elements.namedItem(error.input)?.focus()
    }finally{
      if(client&&client!==session?.api)sendBack(client)
      loading=form.inert=false
      cancel.hidden=true
    }
  }
}

function* chain(page){
  while(page){yield page;page=page.parent}
}
const tabs=['首页','流水','存料卡','我的']
const pages=[home,journal,directory,account]
const touched=page=>[...chain(page)].some(p=>p.dirty)
class Ledger{
  constructor(api,book){
    this.api=api
    this.book=book
    this.floor=book.revision
    this.last=clock()
    this.page=null
    this.busy=false
    this.offline=false
    this.failures=0
    this.pulseId=0
    this.loading=false
    this.presentation=0
    this.shielded=false
    this.checking=false
    this.closing=false
    this.uncertain=null
    this.reconciling=false
  }
  get current(){return session===this}
  get stale(){return this.offline||this.floor>this.book.revision}
  canPresent(page,epoch){
    return this.current&&!document.hidden&&!this.shielded&&this.page===page&&this.presentation===epoch
  }
  async checkPresentation(page,epoch){
    if(!this.canPresent(page,epoch))return false
    const {revision}=await this.api.head()
    if(!this.canPresent(page,epoch))return false
    need(Number.isSafeInteger(revision)&&revision>=this.book.revision,'还没取到最新账本，请重新核对。')
    this.floor=Math.max(this.floor,revision)
    return true
  }
  open(){
    this.api.onExpired(()=>this.expire())
    this.heading=h('h1',{tabindex:-1})
    this.alert=h('div',{id:'message',role:'status','aria-live':'polite',hidden:true})
    this.working=h('div',{id:'progress',hidden:true})
    this.meter=h('span',{class:'status'})
    this.content=h('div',{class:'content'})
    this.backButton=button('返回',()=>this.back(),'back',{'aria-label':'返回'})
    this.add=primary('记一笔',()=>this.navigate(()=>this.start()))
    this.tabs=tabs.map((label,i)=>button(label,()=>this.navigate(()=>pages[i](this)),'tab'))
    const refresh=button('刷新',()=>this.refresh(true),'refresh')
    const font=fontButton()
    this.view=h('div',{class:'workspace'},
      h('aside',{},mark(),h('nav',{'aria-label':'主要页面'},this.tabs),this.add,
        h('div',{class:'identity'},h('strong',{},this.book.username),note(roles[this.book.role]),note(location.host))),
      h('main',{},h('header',{},group(this.backButton,this.heading),actions(font,refresh)),
        h('div',{class:'state'},h('span',{class:'mobile-id'},this.book.username+' · '+roles[this.book.role]+' · '+location.host),this.meter),
        this.alert,this.content))
    root.replaceChildren(this.view,this.working)
    this.touch()
    home(this)
    if(document.hidden)this.hide()
    else this.schedule()
  }
  start(){
    if(!canWrite(this.book)||this.api.pending)return
    if(cards(this.book).length)begin(this)
    else addCard(this,{parent:this.page})
  }
  touch(){
    this.last=clock()
    this.failures=0
    this.offline=false
    this.indicate()
  }
  indicate(){
    const stamp=this.last.slice(0,10)===clock().slice(0,10)?this.last.slice(11):this.last.replace('T',' ')
    this.meter.textContent=(this.offline?'连接中断，上次核对 ':this.stale?'等待更新，上次核对 ':'已核对 ')+stamp
    this.meter.classList.toggle('attention',this.stale)
    this.add.hidden=this.reconciling||!canWrite(this.book)||!cards(this.book).length||this.page?.tab===0||
      this.page?.draft||this.page?.review||!!this.page?.parent
    this.add.disabled=!!this.api.pending
  }
  tell(message,tone='warning',action){
    if(!this.current)return
    if(this.reconciling&&!action){
      action=button('退出登录',()=>this.logout(),'plain')
      message=message||'回执已过期，当前只能查账。请核对原单、金额和经办记录，勿重复记账。'
    }
    setStatus(this.alert,message?(action?[text(message),action]:message):'',tone)
    if(message&&this.alert.getBoundingClientRect().bottom<=0&&!this.page?.draft)this.alert.scrollIntoView({block:'center'})
  }
  problem(error){
    if(!this.current)return
    if(error?.status===401)return this.expire()
    if(this.api.pending&&!this.reconciling){this.prompt();return}
    if(error?.cancelled){
      this.uncertain=null
      this.indicate()
    }
    if(error?.status===409)this.tell(sayError(error),'warning',button('核对最新账本',()=>this.refresh(true)))
    else this.tell(sayError(error))
    focusInput(this.page,error)
  }
  show(page,restoring=false){
    if(!this.current)return
    const previous=this.page
    if(previous)previous.offset=window.scrollY
    const keep=new Set(chain(page))
    for(const p of chain(previous))if(!keep.has(p))p.clean?.()
    this.page=page
    this.heading.textContent=page.title
    document.title=page.title+' · 黄金账户'
    this.tabs.forEach((tab,i)=>i===page.tab?tab.setAttribute('aria-current','page'):tab.removeAttribute('aria-current'))
    this.backButton.hidden=!page.parent&&!page.back
    this.tell('')
    this.content.replaceChildren(page.node)
    if(restoring)page.resume?.()
    this.indicate()
    if(this.api.pending)this.prompt()
    requestAnimationFrame(()=>{
      if(this.page!==page||!this.current)return
      window.scrollTo(0,restoring?page.offset||0:0)
      if(!restoring)this.heading.focus({preventScroll:true})
    })
  }
  async navigate(next,returning=false){
    if(!this.current||this.shielded||this.busy||dialog.open)return
    if(this.api.pending&&!(this.reconciling&&returning)){this.prompt();return}
    const from=this.page
    if((returning?from.dirty:touched(from))&&
        !await confirmAction('这笔还没保存','离开会放弃填写的内容，已保存的账不受影响。','放弃这笔','继续填写'))return
    if(this.current&&this.page===from&&!this.busy)next()
  }
  back(){
    const page=this.page
    if(!page?.parent&&!page?.back)return
    this.navigate(()=>page.back?page.back():this.show(page.parent,true),true)
  }
  async run(label,fn){
    if(this.busy||!this.current)return
    this.busy=true
    this.view.inert=true
    this.view.setAttribute('aria-busy','true')
    setStatus(this.working,busyBar(label),'working')
    this.tell('')
    try{await fn()}
    catch(e){
      this.view.inert=false
      this.problem(e)
    }finally{
      this.busy=false
      this.view.inert=false
      this.view.removeAttribute('aria-busy')
      this.working.replaceChildren()
      this.working.hidden=true
      if(this.current)this.indicate()
    }
  }
  // Queries keep keyboard focus and the current result until a complete replacement arrives.
  async load(page,read,render,{independent=false}={}){
    if(!this.current||page!==this.page)return
    const serial=page.serial=(page.serial??0)+1
    const b=this.book
    const live=()=>this.current&&this.page===page&&serial===page.serial&&(independent||this.book.revision===b.revision)
    let changed=false
    try{
      const result=await read(b)
      if(live()){
        render(result,b)
        page.version=b.revision
      }
    }catch(e){
      if(!live())return
      if(e?.status===409&&!e.issue&&!this.api.pending&&page.snapshotChanged)changed=true
      else this.problem(e)
    }finally{
      if(live()){
        page.loading?.(false)
        if(changed)page.snapshotChanged()
      }
    }
  }
  expire(){
    if(!this.current)return
    this.leave('登录已失效，请重新登录。'+(this.uncertain?'请先查原单和经办记录，核对上笔结果。':''))
  }
  leave(message){
    if(!this.current)return
    clearTimeout(this.timer)
    this.pulseId++
    session=null
    closeDecision()
    for(const page of chain(this.page))page.clean?.()
    this.api.dispose()
    this.page=this.book=this.uncertain=null
    this.content.replaceChildren()
    this.view.replaceChildren()
    login(message)
  }
  async logout(){
    if(!await confirmAction('退出登录',this.api.pending?
      '上一笔仍待确认。退出会移除核对标识和草稿。重新登录后，请先查原单和经办记录。':
      '本页面将清除登录信息，账本中的记录不受影响。','确认退出','继续使用'))return
    if(!this.current)return
    await this.run('正在退出…',async()=>{
      try{
        await this.api.logout()
        this.leave('已退出登录。')
      }catch{
        this.leave('本页面已退出。服务尚未确认，请让管理账本的人核对已登录设备。')
      }
    })
  }
  schedule(elapsed=0){
    clearTimeout(this.timer)
    if(!this.current||this.shielded||document.hidden)return
    const delay=this.failures?Math.min(30000,1000*2**this.failures)+Math.random()*1000:
      Math.max(450,1050+Math.random()*230-elapsed)
    this.timer=setTimeout(()=>this.refresh(),delay)
  }
  hide(){
    clearTimeout(this.timer)
    this.presentation++
    this.pulseId++
    this.checking=this.closing=false
    if(!this.shielded)this.lastFocus=document.activeElement
    this.shielded=root.inert=true
    document.body.classList.add('shield')
    closeDecision()
    privacy.hidden=false
    privacy.replaceChildren(busyBar('正在核对登录…'))
  }
  locked(exit=false){
    this.closing=exit
    const abandon=()=>{
      if(!this.current||!this.shielded||!this.closing)return
      this.api.closePage()
      this.leave('本页面已退出。请管理者核对已登录设备。若有保存中的单据，请先查流水，勿重复记账。')
    }
    const first=exit?button('继续保留',()=>this.locked()):primary('重新核对',()=>this.resume())
    privacy.replaceChildren(h('main',{class:'gate'},box(
      title(exit?'退出此页面？':'账本已遮挡'),
      text(exit?'退出会清除草稿。正在保存的单据可能已经记账，请登录后先查流水。':
        '暂时无法核对登录。填写的内容还在本页，请连网后再试。'),
      actions(first,exit?button('清除并退出',abandon,'danger'):button('退出此页面',()=>this.locked(true),'plain'))
    )))
    first.focus({preventScroll:true})
  }
  async resume(){
    if(!this.current||!this.shielded||document.hidden||this.checking||this.closing)return
    // Visibility is independent of the editor's busy and modal state. A previous
    // request may still be in flight and cannot dismiss this privacy screen.
    this.checking=true
    privacy.replaceChildren(busyBar('正在核对登录…'))
    const epoch=++this.presentation
    const valid=()=>this.current&&!document.hidden&&epoch===this.presentation
    try{
      const head=await this.api.head(this.book.revision)
      const {revision}=head
      if(!valid())return
      need(Number.isSafeInteger(revision)&&revision>=this.book.revision,'还没取到最新账本，请重新核对。')
      if(revision>this.book.revision)this.floor=Math.max(this.floor,revision)
      this.touch()
      this.shielded=root.inert=false
      document.body.classList.remove('shield')
      privacy.hidden=true
      privacy.replaceChildren()
      const target=this.lastFocus
      this.lastFocus=null
      if(target?.isConnected&&target!==document.body)target.focus({preventScroll:true})
      else this.heading.focus({preventScroll:true})
      this.refresh(false,head)
    }catch(error){
      if(!valid())return
      if(error.status===401)return this.expire()
      this.offline=true
      this.indicate()
      this.locked()
    }finally{
      if(valid())this.checking=false
    }
  }
  apply(snapshot){
    if(!this.current)return
    const before=this.book
    const next=checkBook(snapshot,before)
    need(next.revision>=this.floor,'尚未取到这次保存后的结存，请再核对。')
    this.book=next
    this.floor=next.revision
    this.touch()
    const changedMode=next.postingMode!==before.postingMode
    if(next.revision===before.revision&&!changedMode&&next.workOpen===before.workOpen)return
    const page=this.page
    if(page.draft||page.review){
      if(!changedMode&&next.revision===before.revision)return
      page.update?.(before)
      this.tell(changedMode?'记账方式已调整，输入仍在。请重新核对。':page.scoped?'其他人刚记了账。这一笔可以继续，结存以保存结果为准。':
        page.review?'账本有更新，请返回修改，再核对原单和最新结存。':
        '账本有更新，填写的内容已保留。确认前请核对变化。','warning')
    }else page.update?.(before)
  }
  // While editing, update the model only. A form's input elements stay attached.
  async refresh(manual=false,verified=null){
    if(!this.current||document.hidden||this.shielded)return
    if(this.busy||this.loading||dialog.open){this.schedule();return}
    const id=++this.pulseId,base=this.book.revision,started=performance.now()
    const valid=()=>this.current&&id===this.pulseId&&!this.busy&&!dialog.open&&base===this.book.revision
    this.loading=true
    try{
      if(this.api.pending&&!this.reconciling){
        if(this.api.pending.expired){await this.api.head();if(manual)this.prompt();return}
        try{
          const result=await this.api.pendingResult()
          if(valid()&&result){
            await this.run('正在核对保存结果…',()=>this.confirmed(result))
            return
          }
        }catch(e){
          if(!valid())return
          if(e.status!==404)throw e
          if(manual||!this.alert.querySelector('[data-stop]'))this.prompt()
        }
      }
      if(!valid())return
      const head=verified||await this.api.head(base)
      const {revision}=head
      if(!valid())return
      need(Number.isSafeInteger(revision)&&revision>=base,'取到的账本比刚才的旧，已暂停记账。请联系管理员核对。')
      if(revision!==base||manual||this.stale||head.rows){
        const snap=head.rows?head:await this.api.summary()
        if(!valid())return
        need(snap.revision>=revision,'正在等待服务更新，请稍后核对。')
        const sameMode=snap.postingMode===this.book.postingMode
        this.apply(snap)
        if(this.api.pending)this.prompt()
        else if(manual&&sameMode&&snap.revision===base)this.tell('已核对，当前是最新账本。','success')
      }else this.touch()
    }catch(error){
      if(error?.status===401)return this.expire()
      if(!valid())return
      if(!error.cancelled&&![403,404,410].includes(error.status)){
        this.offline=true
        this.failures=Math.min(this.failures+1,5)
      }
      if(manual||error.cancelled||this.api.pending||error.display)this.problem(error)
    }finally{
      this.loading=false
      if(this.current){
        this.indicate()
        this.schedule(performance.now()-started)
      }
    }
  }
  prompt(){
    const pending=this.api.pending
    if(!pending)return
    if(pending.expired){
      if(this.reconciling)this.tell('')
      else this.tell('回执已过期。请查原单和操作记录，不要重复记账。','warning',
        actions(primary('只读核对流水',()=>this.inspect()),button('退出登录',()=>this.logout(),'plain')))
      this.indicate()
      return
    }
    const allowed=pending.missing&&!pending.expired
    const actionsBar=actions(
      primary('核对结果',()=>this.refresh(true)),
      allowed&&button('核对并停止这次保存',()=>this.resolve(false),'',{'data-stop':''}),
      allowed&&button('按原内容重试',()=>this.resolve(true)),
      button('退出登录',()=>this.logout(),'plain'))
    this.tell('结果待确认。请先核对这笔结果，不要再记一遍。','warning',actionsBar)
    this.indicate()
  }
  async inspect(){
    if(!this.current||this.busy||!this.api.pending?.expired||this.reconciling)return
    await this.run('正在读取最新流水…',async()=>{
      const snapshot=await this.api.summary()
      if(!this.current)return
      this.apply(snapshot)
      this.reconciling=true
      this.tabs.forEach(t=>{t.disabled=true})
      journal(this)
    })
  }
  async resolve(retry){
    if(!this.api.pending||this.busy)return
    const ok=await (retry?
      confirmAction('按原内容重试','先核对结果。仍查不到时，只按原单内容和原标识重试。','确认重试','继续等待',false):
      confirmAction('核对并停止这次保存','已保存的单据会保留。如果还没保存，服务将停止这次请求。','确认停止','继续等待'))
    if(!ok||!this.current||!this.api.pending)return
    await this.run('正在核对这笔结果…',async()=>{
      const result=retry?await this.api.retryPending():await this.api.stopPending()
      if(!this.current)return
      if(result)return this.confirmed(result)
      this.uncertain=null
      if(this.page.review)this.show(this.page.parent,true)
      this.tell('本次保存已停止，没有新增单据。请核对后再继续。','success')
    })
  }
  async save(page,prepared,revision){
    if(!this.current||this.page!==page||this.busy)return
    if(this.api.pending)return this.prompt()
    if((revision!==this.book.revision&&!page.scoped)||this.stale){
      this.tell('这次核对的结存已经过时，请返回修改后重新核对。','warning',
        button('核对最新账本',()=>this.refresh(true)))
      return
    }
    await this.run('正在保存…',async()=>{
      this.uncertain={saved:prepared.saved,after:prepared.after}
      try{
        const result=await this.api.submit(revision,prepared.cmd,prepared.original)
        if(this.current)await this.confirmed(result)
      }catch(error){
        if(!this.api.pending)this.uncertain=null
        throw error
      }
    })
  }
  async confirmed(result){
    if(!this.current)return
    this.api.acknowledge(result)
    const {saved:originalTitle='已保存',after}=this.uncertain||{}
    const ticket=result.ticket
    const saved=ticket?({pending:'已送审，尚未入账',withdrawn:'已撤回，未入账',rejected:'已驳回，未入账',
      approved:'已通过并入账',reviewing:'已入账，待复核'})[ticket.state]:originalTitle
    this.uncertain=null
    setStatus(this.working,busyBar(saved+'，正在更新结存…'),'working')
    this.floor=Math.max(this.floor,result.revision)
    const row=result.row
    const resume=()=>{
      if(this.stale){
        this.tell('这笔已经保存，请先刷新结存再继续。','warning',button('刷新',()=>this.refresh(true)))
        return
      }
      after.run(result)
    }
    const footer=after?actions(primary('回到正在填写的单',resume)):
      actions(ticket&&button('我的提交',()=>workflow(this,'history')),row&&primary('查看原单',()=>detailPage(this,row.i)),canWrite(this.book)&&button(row?'再记一笔':'记一笔',()=>this.start()),
        button('回首页',()=>home(this)))
    const message=h('section',{class:'panel good'},title(saved),ticket&&text('申请 '+ticket.number,'lead'),
      row&&text('单号　'+row.id,'lead'),note(ticket&&!row?'结存和款项未变。请在「我的提交」里查看处理结果。':'服务端已确认这次操作。'))
    const page={title:'保存结果',tab:0,node:group(message,footer),parent:after?.parent,back:after?resume:()=>home(this)}
    this.show(page)
    try{
      const snapshot=await this.api.afterSave(result)
      if(this.current)this.apply(snapshot)
    }catch(error){
      if(error.status===401)return this.expire()
      if(!this.current)return
      this.offline=true
      this.tell(saved+'，最新结存暂未取到。请先核对，勿重复记账。','warning',button('刷新账本',()=>this.refresh(true)))
    }
  }
}

document.addEventListener('visibilitychange',()=>{
  if(!session)return
  if(document.hidden)session.hide()
  else session.resume()
})
window.addEventListener('offline',()=>{
  if(!session)return
  session.offline=true
  session.indicate()
})
window.addEventListener('online',()=>session?.shielded?session.resume():session?.refresh())
window.addEventListener('pagehide',()=>{
  attempt++
  if(session){
    const client=session.api
    // Nothing from this ledger should reappear from the browser's page cache.
    client.closePage()
    session.leave('此页面已经关闭，请重新登录。')
  }else login()
})
window.addEventListener('beforeunload',e=>{
  if(!session||!session.api.pending&&!touched(session.page)&&!session.busy)return
  e.preventDefault()
  e.returnValue=''
})
document.addEventListener('keydown',e=>{
  if(!session||session.shielded||dialog.open||e.defaultPrevented||e.isComposing||e.key!=='Escape'||e.target.tagName==='SELECT')return
  if(session.page?.parent||session.page?.back){e.preventDefault();session.back()}
})
login()
