import { kinds, grams, money, need } from './domain.mjs'
import { actions, badge, box, button, busyBar, confirmAction, detail, field, group,
  h, input, note, primary, select, text, title } from './ui.mjs'

const modes={direct:'直接记账',review:'事后复核',approval:'审核后记账'}
const help={
  direct:'确认后立即入账。',
  review:'确认后立即入账，管理者之后核对。',
  approval:'先送审，管理者通过后才改变结存和收付款。'
}
const states={pending:'待审核，尚未入账',reviewing:'已入账，待复核',approved:'已通过并入账',
  reviewed:'已复核',rejected:'已驳回，未入账',withdrawn:'已撤回，未入账'}
const captions={approve:'通过并入账',review:'确认已复核',withdraw:'撤回申请',reject:'驳回申请'}
const effects={approve:'立即记入正式账本。',review:'只记录复核结果，结存和金额不再变化。',
  withdraw:'这次申请不会入账。',reject:'本单不会入账，提交人能看到驳回原因。'}
const result={policy:'记账方式已更新。已提交的单据仍按原方式处理。',approve:'已通过并入账。',review:'复核完成。',
  withdraw:'已撤回，未入账。',reject:'已驳回，未入账。'}

const blockedReasons={
  member:'提交人已不能记账，暂不能通过。',
  party:'涉及的档案已变化，请核对后重新提交。',
  voided:'原单已作废，不能再入账。',
  changed:'原单已变化，请核对后重新提交。',
  weight:'扣料卡的结存已变化，请核对后重新提交。',
  remaining:'收款超过余款。'
}
function impact(item,payment){
  const {afterDebit,afterDue,blocked,remaining,total,t}=item
  const safe=Number.isSafeInteger
  need((payment?t===0||t===5:item.amount==null)&&
    (!payment||safe(item.amount)&&item.amount>0&&typeof item.reference==='string'&&item.reference)&&
    (total==null||safe(total)&&total>0)&&
    (blocked==null||Object.hasOwn(blockedReasons,blocked)&&item.state==='pending')&&
    (blocked==='remaining'?payment&&t===5&&safe(remaining)&&remaining>=0&&remaining<item.amount:remaining==null)&&
    (afterDebit==null||!payment&&(t===1||t>=3)&&safe(afterDebit))&&
    (afterDue==null||payment&&total!=null&&safe(afterDue)&&afterDue<=total-item.amount&&(t!==5||afterDue>=0))&&
    (afterDue==null&&afterDebit==null||item.state==='pending'&&!blocked&&!item.voided),
    '无法核对通过后的结果，请重新读取。')
  if(blocked)return blockedReasons[blocked]+(blocked==='remaining'?'当前还可收 '+money(remaining)+'。':'')
  if(item.voided)return '原单已作废。'
  if(afterDebit!=null)return '通过后，'+(t===1?item.names[0]:item.names[1])+
    (afterDebit<0?' 我方欠料 '+grams(-afterDebit):' 余料 '+grams(afterDebit))+'。'
  if(afterDue!=null)return '通过后'+(afterDue===0?(t===5?'已收齐':'已付清'):
    afterDue<0?'多付 '+money(-afterDue):(t===5?'待收 ':'待付 ')+money(afterDue))+'。'
  return ''
}

function description(item){
  need(Number.isSafeInteger(item.number)&&item.number>0&&Object.hasOwn(states,item.state)&&
    (item.mode==='approval'||item.mode==='review')&&['create','payment'].includes(item.action)&&
    Number.isInteger(item.t)&&kinds[item.t]&&Array.isArray(item.names)&&
    item.names.length===(item.t===5?3:2)&&item.names.every(n=>typeof n==='string'&&n)&&
    Number.isSafeInteger(item.w)&&item.w>0&&typeof item.member==='string','单据内容无法核对，请重新读取。')
  const payment=item.action==='payment'
  const [a,b,buyer]=item.names
  const effect=impact(item,payment)
  const route=payment?(item.t===5?'向 '+buyer+' 收款':'付给 '+a)+'，克重不变':
    item.t===0?'向 '+a+' 采购，存入 '+b:item.t===1?'从 '+a+' 转到 '+b+'，全账克重不变':
    item.t===5?'卖给 '+buyer+'，从 '+b+' 扣料':item.t===2?'存入 '+b:'从 '+b+' 扣料'
  const label=payment?(item.t===5?'收款':'付款'):item.direct?'直送采购':kinds[item.t]
  const value=payment?money(item.amount):grams(item.w)
  const lines=[['提交人',item.member],['提交时间',item.submitted],['业务时间',item.d],['业务方向',route]]
  if(item.reference)lines.push(['原单号',item.reference])
  if(item.material)lines.push(['料型',item.material])
  if(item.price!=null)lines.push(['单价',String(item.price)+' 元/克'])
  if(item.total!=null)lines.push([payment?'原单金额':'本单金额',money(item.total)])
  if(payment){
    lines.push(['原单重量',grams(item.w)],['收付方式',item.method],['经办人',item.handledBy])
    if(item.from)lines.push(['从',item.from],['到',item.to])
  }
  if(item.note)lines.push(['备注',item.note])
  if(item.by)lines.push(['处理人',item.by],['处理时间',item.decided])
  if(item.reason)lines.push(['驳回原因',item.reason])
  const heading=label+'　'+value
  const total=!payment&&item.total!=null?'，金额 '+money(item.total):''
  const reference=payment?'原单号 '+item.reference+'。':''
  const warning=!!item.blocked||item.voided||item.afterDebit<0||item.afterDue<0
  return {heading,lines,warning,effect,summary:item.member+' 的第 '+item.number+' 号申请，'+heading+total+'。'+reference+route+'。'}
}

export function workflow(ctx,initial=ctx.book.role==='owner'?'open':'history'){
  const owner=ctx.book.role==='owner'
  const body=group()
  function pendingList(){
    body.replaceChildren(busyBar('正在读取单据…'),button('重新读取',load))
  }
  pendingList()
  let view=initial,cursor=0,previous=[]
  const page={title:owner?'审核与复核':'我的提交',tab:3,parent:ctx.page,node:body,resume:load}
  function show(which){
    view=which
    cursor=0
    previous=[]
    load()
  }
  async function decide(target,command,summary){
    if(!await confirmAction(command.action==='policy'?'调整记账方式':captions[command.action],summary,
      command.action==='policy'?'确认调整':'确认'+(command.action==='review'?'复核':captions[command.action]),'再看看',
      ['withdraw','reject'].includes(command.action)))return
    if(!ctx.current||ctx.page!==target||ctx.api.pending)return
    await ctx.run('正在核对处理结果…',async()=>{
      let response
      try{response=await ctx.api.decide(command)}
      catch(e){
        if(e.status===409&&target===page&&ctx.current&&ctx.page===target){
          pendingList()
          load()
        }
        if(!e.status||e.status>=500){
          ctx.tell('暂时没有收到结果，请查看处理记录后再操作。','warning',button('查看处理记录',()=>{
            ctx.show(page)
            show('history')
          }))
          return
        }
        throw e
      }
      need(response?.ok===true,'结果需要核对，请查看处理记录。')
      if(!ctx.current||ctx.page!==target)return
      pendingList()
      ctx.show(page)
      ctx.tell(result[command.action],'success')
      load()
      try{
        const latest=await ctx.api.summary()
        if(ctx.current)ctx.apply(latest)
      }catch(e){
        if(e.status===401)throw e
        ctx.tell(result[command.action]+'最新结存暂未取到。','warning',button('重新连接',()=>ctx.refresh(true)))
      }
    })
  }
  function reject(item,summary){
    const reason=input('reason',{maxLength:200,placeholder:'例如　请核对存料卡'})
    const form={title:'驳回申请',parent:page,tab:3,draft:true,node:box(title('第 '+item.number+' 号申请'),text(summary),
      field('驳回原因',reason),actions(button('返回',()=>ctx.back()),button('驳回申请',()=>{
        if(!reason.value.trim()){ctx.tell('请填写驳回原因，方便提交人核对。');reason.focus();return}
        decide(form,{action:'reject',number:item.number,reason:reason.value.trim()},summary+effects.reject)
      },'danger')))}
    reason.addEventListener('input',()=>{form.dirty=!!reason.value})
    ctx.show(form)
  }
  function card(item){
    const {heading,lines,summary,warning,effect}=description(item)
    const act=action=>decide(page,{action,number:item.number},summary+(action==='approve'?effect:'')+effects[action])
    const buttons=[]
    if((view==='open'||!owner)&&item.state==='pending'){
      if(owner){
        if(!item.voided&&!item.blocked)buttons.push(primary(captions.approve,()=>act('approve')))
        buttons.push(button(captions.reject,()=>reject(item,summary),'outline-risk'))
      }else buttons.push(button(captions.withdraw,()=>act('withdraw'),'outline-risk'))
    }
    if(view==='open'&&owner&&!item.voided&&item.state==='reviewing')
      buttons.push(primary(captions.review,()=>act('review')))
    return box(h('div',{class:'line'},badge('申请 '+item.number),text(states[item.state],'lead')),title(heading),
      effect&&text(effect,warning?'negative':'lead'),detail(...lines),buttons.length?actions(...buttons):null)
  }
  function member(m){
    need(Object.hasOwn(modes,m.mode)&&Number.isSafeInteger(m.id),'成员信息需要重新核对。')
    const choice=select('policy-'+m.id,Object.entries(modes),m.mode)
    const explanation=note(help[m.mode])
    choice.onchange=()=>{explanation.textContent=help[choice.value]}
    return box(field(m.username+' 的记账方式',choice),explanation,button('保存方式',()=>{
      const mode=choice.value
      if(mode===m.mode){ctx.tell('当前已是'+modes[mode]+'。','success');return}
      decide(page,{action:'policy',member:m.id,previous:m.mode,mode},m.username+' 改为'+modes[mode]+'。'+help[mode]+'只影响之后的新单。')
    }))
  }
  function load(){
    // A work list has its own snapshot. The summary may arrive first after an
    // approval. The page and request sequence still guard against late replies.
    ctx.load(page,()=>ctx.api.work(view==='history',cursor),data=>{
      need(data.manager===owner&&Array.isArray(data.items)&&Array.isArray(data.members)&&Object.hasOwn(modes,data.mode),
        '无法核对当前身份和单据。')
      const controls=actions(...[...['open','history'],...(owner?['members']:[])].map(key=>
        button(({open:'待处理',history:'处理记录',members:'成员记账方式'})[key],()=>show(key),
          view===key?'primary':'',{'aria-pressed':view===key})))
      const settings=view==='members'
      const items=settings?data.members.map(member):data.items.map(card)
      body.replaceChildren(controls,owner?
        note(settings?'只影响后续记账与收付款。已提交的单据仍按原方式处理。':'待审核的单据还没入账。已入账的单据复核时不会再记一遍。'):
        note('当前方式为'+modes[data.mode]+'。'+help[data.mode]),
        ...items.length?items:[box(title(settings?'还没有可设置的记账成员':view==='open'?'没有待处理的单据':'还没有提交记录'))],
        actions(button('刷新列表',load),
          !settings&&previous.length>0&&button('上一页',()=>{cursor=previous.pop();load()}),
          !settings&&data.next&&button('下一页',()=>{previous.push(cursor);cursor=data.next;load()})))
    },{independent:true})
  }
  ctx.show(page)
  load()
}
