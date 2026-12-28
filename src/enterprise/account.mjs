import { clock, need, roles } from './domain.mjs'
import { actions, badge, box, button, busyBar, confirmAction, detail, field, group, h, input, note,
  primary, select, submit, submitForm, text, title } from './ui.mjs'
import { workflow } from './workflow.mjs'
import { report } from './browse.mjs'

export function account(ctx){
  const b=ctx.book
  const overview=box(title(b.username),detail(['当前权限',roles[b.role]],['账本地址',location.host]),
    note('浏览器仅在本页保持登录，刷新或关闭后需要重新登录。'))
  const controls=box(title('登录和设备'),actions(
    b.role==='owner'&&primary('添加设备',()=>invite(ctx)),button('已登录设备',()=>devices(ctx)),
    !b.paired&&button('修改密码',()=>changePassword(ctx))),
    b.paired&&note('通过加入码授权。下次登录，请管理者用原名称和相同权限重新授权。'))
  ctx.show({title:'我的',tab:3,node:group(overview,controls,
    box(title('对账'),actions(button('进销存汇总',()=>report(ctx)),
      b.postingMode&&b.role==='owner'&&button('审核与复核',()=>workflow(ctx)),
      b.postingMode&&b.role==='editor'&&b.workOpen&&button('我的提交',()=>workflow(ctx)))),
    box(title('离开本机'),note('共用设备离开前请先退出，账本中的记录不受影响。'),
      button('退出登录',()=>ctx.logout(),'outline-risk')),
    note('黄金账户 · 联网版　1.0.0 RC 2　'+location.host))})
}
function devices(ctx){
  const list=group(busyBar('正在核对已登录设备…'))
  const page={title:'已登录设备',tab:3,parent:ctx.page,node:group(
    note(ctx.book.role==='owner'?'核对使用名称、登录时间和系统。撤销后，该设备不能继续查看或记账。':'这里列出当前账号的登录。'),
    button('刷新设备',load),list),resume:load}
  async function revoke(device,time){
    if(!await confirmAction('撤销这台设备',device.username+' · '+device.device+' · '+time+
      ' 登录。撤销将阻止后续访问，无法收回已导出的文件。','确认撤销','保留设备'))return
    if(!ctx.current||ctx.page!==page)return
    ctx.run('正在撤销…',async()=>{
      await ctx.api.revoke(device.id)
      if(!ctx.current)return
      ctx.tell('已撤销这台设备。','success')
      load()
    })
  }
  function load(){
    ctx.load(page,()=>ctx.api.devices(),({devices})=>{
      list.replaceChildren(...devices.map(d=>{
        const time=clock(Date.parse(d.created)).replace('T',' ')
        const mine=d.username===ctx.book.username
        const allowed=!d.current&&(mine||ctx.book.role==='owner'&&d.role!=='owner')
        return box(h('div',{class:'line'},title(d.username),d.current&&badge('本机')),
          detail(['权限',roles[d.role]],['设备',d.device==='Web'?'浏览器':d.device],['登录时间',time],
            ['到期时间',clock(Date.parse(d.expires)).replace('T',' ')]),
          allowed&&button('撤销这台设备',()=>revoke(d,time),'outline-risk'))
      }))
    })
  }
  ctx.show(page)
  load()
}

function invite(ctx){
  const name=input('username',{maxLength:48,placeholder:'例如　柜台平板'})
  const role=select('role',[['viewer','只读 · 可以查账'],['editor','记账 · 可以录入、补图和登记收付']])
  const again=button('重新授权同名设备',()=>generate(true))
  again.hidden=true
  name.oninput=role.onchange=()=>{again.hidden=true}
  const node=submitForm(()=>generate(false),box(field('设备使用名称',name,'可填中文、字母、数字、点、短横线和下划线。'),
    field('允许做什么',role),note('只读不能记账、看原图或导出。请按实际需要授权。')),
    actions(button('取消',()=>ctx.back()),submit('生成加入码'),again))
  const page={title:'添加设备',node,parent:ctx.page,tab:3}
  async function generate(renew){
    const username=name.value.trim(),grant=role.value
    if(!/^[-_.\p{L}\p{N}]{1,48}$/u.test(username)){
      name.focus()
      ctx.tell('请填写便于区分的名称，不要包含空格或联系方式。')
      return
    }
    const who=username+' · '+roles[grant]
    if(!await confirmAction(renew?'重新授权同名设备':'核对新设备',
      who+'。'+(renew?'之前未使用的加入码立即失效。新的设备加入后，原设备会退出。':
        '只向准备授权的设备展示加入码。'),renew?'重新授权':'生成加入码','返回核对',renew))return
    if(!ctx.current||ctx.page!==page)return
    ctx.run('正在生成加入码…',async()=>{
      const epoch=ctx.presentation
      let ticket
      try{
        ticket=await ctx.api.invite(username,grant,renew)
        if(await ctx.checkPresentation(page,epoch)&&ctx.canPresent(page,epoch)){
          showCode(ctx,who,ticket)
          ticket=null
        }
      }catch(error){
        if(error.status!==409)throw error
        again.hidden=renew
        ctx.tell(renew?'名称、权限或状态不符。请核对原名称和权限，或联系管理员。':
          '名称已使用。换设备时，请核对原名称和相同权限，再重新授权。')
      }finally{
        if(ticket?.code){
          await ctx.api.cancelInvite(ticket.code).catch(()=>{})
          ticket.code=''
          ctx.tell('本次未显示加入码。请先核对已登录设备，需要时重新授权。')
        }
      }
    })
  }
  ctx.show(page)
}

function showCode(ctx,who,ticket){
  need(/^\d{10}$/.test(ticket.code)&&Number.isFinite(Date.parse(ticket.expires)),'未能显示加入码，请重新授权。')
  const value=text(ticket.code.slice(0,5)+' '+ticket.code.slice(5),'join-code')
  const time=note('')
  const stop=button('取消这个加入码',async()=>{
    if(!await confirmAction('取消加入码','未使用的码将失效，已经登录的设备需要另外撤销。','确认取消','继续显示'))return
    if(!ctx.current||ctx.page!==page||!ticket.code)return
    ctx.run('正在取消…',async()=>{
      try{await ctx.api.cancelInvite(ticket.code)}
      catch(error){
        if(error.status!==404)throw error
        clean()
        ctx.tell('加入码已使用或过期，请核对已登录设备。')
        return
      }
      if(!ctx.current)return
      account(ctx)
      ctx.tell('已取消加入码。','success')
    })
  },'outline-risk')
  function clean(){
    clearInterval(timer)
    ticket.code=''
    value.replaceChildren()
    stop.disabled=true
  }
  function tick(){
    const seconds=Math.max(0,Math.ceil((Date.parse(ticket.expires)-Date.now())/1000))
    if(!seconds){clean();time.textContent='加入码已过期，请重新授权。';return}
    time.textContent='还剩 '+Math.floor(seconds/60)+' 分 '+String(seconds%60).padStart(2,'0')+' 秒，只能用一次。'
  }
  const page={title:'使用加入码',tab:3,clean,back:()=>account(ctx),
    node:group(box(title(who),text('在新设备选择「用加入码」，填下面的地址和数字。'),text(location.host,'domain'),
      value,time,note('请勿放入截图、消息或网址。')),
      actions(primary('核对已登录设备',()=>{account(ctx);devices(ctx)}),stop))}
  const timer=setInterval(tick,1000)
  tick()
  ctx.show(page)
}

function changePassword(ctx){
  const secret=name=>input(name,{type:'password',maxLength:256})
  const old=secret('old'),next=secret('next'),repeat=secret('repeat')
  function clean(){old.value=next.value=repeat.value=''}
  const page={title:'修改密码',parent:ctx.page,tab:3,clean,
    node:submitForm(save,box(field('当前密码',old),field('新密码',next,'请填写 12 至 256 个字符，不要与其他服务共用。'),
      field('再次输入新密码',repeat),note('修改后，包括本机在内的所有设备都要重新登录。')),
      actions(button('取消',()=>ctx.back()),submit('修改密码')))}
  async function save(){
    if(old.value.length<12||next.value.length<12||!next.value.trim()||next.value===old.value)
      return ctx.tell('请检查当前密码和新密码。密码至少 12 个字符，且不能相同。')
    if(next.value!==repeat.value)return ctx.tell('两次新密码不同，请核对。')
    if(!await confirmAction('修改密码并退出','所有登录设备都要重新登录。','确认修改'))return
    if(!ctx.current||ctx.page!==page)return
    await ctx.run('正在修改密码…',async()=>{
      await ctx.api.password(old.value,next.value)
      if(ctx.current)ctx.leave('密码已修改，请用新密码登录。')
    })
  }
  ctx.show(page)
}
