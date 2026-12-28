import { active, amount, balance, calculate, canManage, canWrite, cards, changes, checkRow, choices, clock,
  day, decimal, direction, entry, ids, initial, kinds, methods, money, need, party, paySum,
  settlement, stock, today, unitPrice, weight } from './domain.mjs'
import { actions, box, button, buttonLink, check, checkInput, dateField, decimalInput, detail, field, group, h,
  input, note, options, pairs, picked, primary, select, submit, submitForm, text, title } from './ui.mjs'

function differences(previous,next){
  if(previous.revision===next.revision)return null
  const rows=[]
  for(let i=0;i<next.directory.names.length;i++){
    const n=next.directory.names[i]
    const old=previous.directory.names[i]
    if(old===n&&active(previous,i)===active(next,i)&&previous.balances[i]===next.balances[i])continue
    const describe=(b,i)=>!b.directory.names[i]?'无':b.directory.names[i]+(active(b,i)?'':'（停用）')+
      (b.directory.profiles[i]?.stock?' '+balance(b.balances[i]):'')
    rows.push(['档案 '+(i+1),describe(previous,i)+' → '+describe(next,i)])
  }
  for(const [key,label] of [['dueIn','待收'],['dueOut','待付'],['overpaid','采购多付']]){
    if(previous[key]!==next[key])rows.push([label,money(previous[key])+' → '+money(next[key])])
  }
  return h('section',{class:'panel attention-panel'},title('填写期间账本有更新'),
    rows.length?detail(...rows):note('原单或其他内容已变化，请再次核对。'))
}

function editor(ctx,{name,parent=ctx.page,tab=parent.tab,contents,accept='核对这一笔',prepare,update,clean}){
  const base=ctx.book
  function sync(){
    if(!ctx.current||page.version===ctx.book.revision)return
    update?.()
    page.version=ctx.book.revision
  }
  const form=submitForm(verify,contents,actions(button('取消',()=>ctx.back()),submit(accept)))
  const page={title:name,tab,node:form,parent,draft:true,dirty:false,update:sync,resume:sync,clean,version:base.revision}
  form.addEventListener('input',()=>{page.dirty=true})
  form.addEventListener('change',()=>{page.dirty=true})
  function verify(){
    if(ctx.page!==page||!ctx.current||ctx.busy)return
    if(ctx.api.pending)return ctx.prompt()
    if(ctx.stale)return ctx.tell('当前显示上次核对的账本，请先连接服务。','warning',
      button('核对最新账本',()=>ctx.refresh(true)))
    ctx.run('正在核对…',async()=>{
      const b=ctx.book
      need(canWrite(b),'当前身份不能记账。')
      const ready=await prepare(b)
      if(!ctx.current||ctx.page!==page)return
      const cmd=ready.cmd
      if(b.objectWrites===true&&(cmd.action==='create'||ready.original)){
        const row=ready.original??cmd
        const ids=row.t===5?[row.a,row.b,row.buyer]:[row.a,row.b]
        cmd.scope={names:ids.map(i=>b.directory.names[i])}
        if(ready.original)cmd.scope.changes=row.logs.length
        else if(cmd.t===1||cmd.t>=3)cmd.scope.debit=b.balances[cmd.t===1?cmd.a:cmd.b]
      }
      const mode=cmd.scope&&['create','payment'].includes(cmd.action)?b.postingMode:null
      if(mode&&mode!=='direct')cmd.scope.mode=mode
      const awaiting=mode==='approval'
      const edit=button('返回修改',()=>ctx.back())
      const save=button(awaiting?'提交审核':ready.accept,()=>ctx.save(review,ready,b.revision),ready.cmd.action==='void'?'danger':'primary')
      const review={title:'核对这一笔',tab,parent:page,review:true,scoped:!!cmd.scope,
        node:group(ready.similar&&h('section',{class:'panel attention-panel',role:'status'},text(ready.similar)),
          differences(base,b),box(title(ready.title),detail(...ready.lines),
          ready.warning&&text(ready.warning,'attention'),
          note(awaiting?'需要管理者审核。提交后不改变结存和款项，通过后才入账。':
            mode==='review'?'确认后立即入账，管理者会再复核。':'请核对方向、数字和原单。确认后会在同一本账上登记。'),actions(edit,save)))}
      ctx.show(review)
    })
  }
  ctx.show(page)
  return page
}

export function begin(ctx){
  const tips=['买入金料，记重量与应付','只换存放位置，全账不变','把账外的金料存进来','从账内转到账外',
    '拿金料去兑换，工费另记','卖出金料，记扣料与应收','记录本次实际消耗']
  const tile=t=>buttonLink(choices[t],tips[t],()=>newEntry(ctx,t))
  ctx.show({title:'记一笔',tab:0,parent:ctx.page,node:group(title('这笔是什么业务？'),
    h('div',{class:'tiles main-choices'},[0,5,1].map(tile)),title('其他业务'),
    h('div',{class:'tiles more-choices'},[2,3,4,6].map(tile)),
    note('补记已付或已收的钱，请在「流水」里找到原单，选择登记付款或登记收款。'))})
}

function newEntry(ctx,t){
  const trade=t===0||t===5
  const partner=select('party',[])
  const direct=checkInput('direct')
  const card=select('card',[]),source=select('source',[])
  const selected=new Map()
  function choose(control,label,isParty=false){
    const hint=note('')
    control.onchange=()=>{hint.textContent=control.value!==''?'已选　'+control.selectedOptions[0].text:''}
    selected.set(control,isParty)
    return h('div',{class:'group card-choice'},field(label,control),hint,actions(button(isParty?'新建往来方':'新建存料卡',()=>{
      addCard(ctx,{parent:page,party:isParty,after:i=>{
        refresh(control,i)
        page.dirty=true
      }})
    },'plain')))
  }
  function refresh(newField,key){
    const b=ctx.book
    for(const [control,isParty] of selected){
      const available=isParty?ids(b).filter(i=>party(b,i)):cards(b)
      const choices=available.map(i=>[i,b.directory.names[i]+(isParty?'':'　'+balance(b.balances[i]))])
      const chosen=control===newField?key:control.options.length?control.value:available.length===1?available[0]:''
      options(control,[['','请选择'],...choices],chosen)
      control.onchange()
    }
  }
  const route=box(trade&&choose(partner,t===0?'向谁买':'卖给谁',true),
    t===1&&choose(source,'从哪张卡转出'),
    choose(card,t===0?'存到哪里':t===1?'转入哪张卡':t===2?'存入哪张卡':t===3?'从哪张卡取出':'从哪张卡扣料'),
    t===0&&check('直送采购，卖方直接交给收料方',direct),
    t===1&&note('同一次转存只记一张单，转出和转入的克重相同。'))
  refresh()
  const mg=decimalInput('weight'),price=decimalInput('price'),total=decimalInput('amount')
  const manual=checkInput('manual'),estimate=h('p',{class:'lead','aria-live':'polite'})
  const totalField=field('按单据填写总额（元）',total,'取消勾选即可恢复自动计算。')
  const material=select('material',[['','不指定'],...['板料','旧料','散料'].map(x=>[x,x])])
  const date=dateField('day',today(),today())
  const memo=input('note',{maxLength:120})
  function showValue(){
    totalField.hidden=total.disabled=!manual.checked
    if(manual.checked){estimate.textContent='总额按单据填写。';return}
    if(!mg.value||!price.value){
      estimate.textContent=t===0?'不填单价或总额时，记为未定价采购。':'请填单价或按单据填写总额。'
      return
    }
    try{
      estimate.textContent=(t===0?'应付　':'应收　')+money(calculate(weight(mg.value),unitPrice(price.value)))
    }catch(e){estimate.textContent=e.message}
  }
  mg.oninput=price.oninput=manual.onchange=showValue
  showValue()
  const details=box(field('重量（克）',mg,'最多 3 位小数，例如 10.125'),
    trade&&group(field('单价（元/克）',price,'最多 4 位小数'),estimate,check('按单据填写总额',manual),
      totalField,field('料型（选填）',material)),field('业务日期',date),
    field(t===6?'自用用途（必填）':t===4?'换了什么（选填）':'备注（选填）',memo))
  const page=editor(ctx,{name:'记'+kinds[t],contents:h('div',{class:'entry-fields'},route,details),update:refresh,
    prepare:b=>entry(b,t,{party:picked(partner),source:picked(source),card:picked(card),weight:mg.value,
      price:price.value,manual:manual.checked,material:material.value,amount:total.value,day:date.value,note:memo.value,
      direct:direct.checked})})
}

const normalize=s=>s.trim().normalize('NFKC').toLocaleLowerCase()
function nameOf(b,value,ignore=-1){
  const name=value.trim()
  need(name&&name.length<=48,'请填写 1 至 48 字的名称。','name')
  need(!b.directory.names.some((n,i)=>i!==ignore&&n&&normalize(n)===normalize(name)),
    '已有相同名称，请核对是否能直接选用。','name')
  return name
}
function copyDirectory(b){
  const {names,profiles,archived,links,labels,cardOrder}=b.directory
  return {names:names.slice(),profiles:profiles.slice(),archived:archived.slice(),links:links.slice(),labels:labels.slice(),
    ...(cardOrder&&{cardOrder:cardOrder.slice()})}
}

export function addCard(ctx,{parent,party:only=false,after}){
  const name=input('name',{maxLength:48})
  const types=only?['公司','个人']:['本店','公司','个人']
  const type=select('type',types.map(t=>[t,t]),only||ctx.book.directory.profiles.some(p=>p?.type==='本店')?'公司':'本店')
  const holds=checkInput('holds',!only)
  const value=decimalInput('opening')
  const before=field('原有存料（克）',value,'没有就留空。我方欠料时，请在数字前加负号。')
  const zero=note('新档案从零开始，不改变已有存料。')
  function adjust(){
    holds.disabled=!only||type.value==='本店'
    if(holds.disabled)holds.checked=true
    const allowed=canManage(ctx.book)&&!ctx.book.entries
    before.hidden=!allowed||!holds.checked
    zero.hidden=allowed
  }
  type.onchange=holds.onchange=adjust
  adjust()
  const contents=box(field('名称',name),field('这是哪里',type,'本店库存只用来存料。公司或个人也可以和店里买卖。'),
    check('也在这里存料',holds),before,zero)
  editor(ctx,{name:only?'添加往来方':'添加存料卡',tab:2,parent,contents,accept:'核对档案',
    prepare:b=>{
      const label=nameOf(b,name.value)
      const mg=holds.checked?initial(value.value):0
      need(!mg||canManage(b)&&b.entries===0,'已有流水或没有期初权限。请核对后清空原有存料。','opening')
      const directory=copyDirectory(b),id=directory.names.length
      directory.names.push(label)
      directory.profiles.push({type:type.value,stock:holds.checked})
      directory.links.push([])
      if(holds.checked)directory.cardOrder?.push(id)
      return {title:'核对新档案',accept:'确认保存档案',saved:'档案已保存',
        cmd:{action:'directory',directory,opening:[...b.opening,mg]},
        lines:[['名称',label],['类型',type.value],['原有存料',holds.checked?balance(mg):'只登记买卖']],
        after:after&&{parent,run:result=>{
          need(result.directory?.names[id]===label,'档案已保存。请核对新档案名称。')
          after(id)
          ctx.show(parent,true)
        }}}
    }})
}

export function editCard(ctx,id){
  const b=ctx.book
  const name=input('name',{value:b.directory.names[id],maxLength:48})
  const held=b.directory.profiles[id].stock
  const holds=checkInput('holds',held),archive=checkInput('archive',!active(b,id))
  holds.disabled=held
  const contents=box(field('名称',name),check('开通存料卡',holds),check('停用这个档案',archive),
    note('停用后不再录入新业务，原单、编号和结存不变。'))
  editor(ctx,{name:'编辑档案',contents,accept:'核对更改',prepare:book=>{
    need(canManage(book)&&book.directory.names[id]===b.directory.names[id]&&active(book,id)===active(b,id)&&
      book.directory.profiles[id]?.stock===held&&book.directory.profiles[id]?.type===b.directory.profiles[id].type&&
      b.opening[id]===book.opening[id],'这个档案已变化，请返回档案重新核对。')
    const directory=copyDirectory(book),label=nameOf(book,name.value,id)
    directory.names[id]=label
    directory.profiles[id]={...directory.profiles[id],stock:holds.checked}
    if(holds.checked&&!held)directory.cardOrder?.push(id)
    directory.archived=directory.archived.filter(i=>i!==id)
    if(archive.checked)directory.archived.push(id)
    return {title:'核对档案',accept:'确认保存档案',saved:'档案已保存',
      cmd:{action:'directory',directory,opening:book.opening},
      lines:[['原名称',b.directory.names[id]],['名称',label],['可存料',holds.checked?'是':'否'],
        ['状态',archive.checked?'停用':'启用']] }
  }})
}

export function opening(ctx,id){
  const first=ctx.book
  const value=decimalInput('opening')
  value.value=decimal(first.opening[id])
  editor(ctx,{name:'设置期初',contents:box(title(first.directory.names[id]),field('期初重量（克）',value),
    note('这是第一笔业务之前的原有存料。欠料时请在数字前加负号。')),accept:'核对期初',
    prepare:b=>{
      need(canManage(b)&&stock(b,id)&&b.entries===0,'已有流水或档案已停用，不能再改期初。')
      need(b.opening[id]===first.opening[id]&&b.directory.names[id]===first.directory.names[id],
        '这张卡的名称或期初已变化，请返回档案重新核对。')
      const opening=b.opening.slice()
      opening[id]=weightOrZero(value.value)
      return {title:'核对期初存料',accept:'确认期初',saved:'期初已保存',cmd:{action:'opening',opening},
        lines:[[b.directory.names[id],balance(b.opening[id])+' → '+balance(opening[id])]],
        warning:'登记第一张单后，期初不能再修改。'}
    }})
}
function weightOrZero(value){
  need(value.trim(),'请填写重量，没有请填 0。','opening')
  return initial(value)
}

async function latest(ctx,book,row){
  const current=await ctx.api.entry(book.revision,row.i)
  checkRow(book,current)
  need(current.id===row.id&&!current.voided,'原单已变更或作废，请返回流水核对。')
  const changed=current.pays.length!==row.pays.length||current.logs.length!==row.logs.length
  const lines=[['原单',row.id],['方向',direction(book,current)]]
  if(changed)lines.push(['原单有更新','已收付 '+money(paySum(row))+' → '+money(paySum(current))])
  return {current,lines}
}
export function payment(ctx,row){
  const sell=row.t===5,verb=sell?'收款':'付款'
  const choices=select('method',methods.map(n=>[n,n]))
  const from=input('payer',{maxLength:70}),to=input('payee',{maxLength:70})
  const bank=group(field('付款账户说明',from),field('收款账户说明',to),
    note('各填 5 到 70 字。用可区分账户的简称，避免填写完整账号。'))
  const date=input('time',{type:'datetime-local',value:clock(),max:today()+'T23:59',min:(sell?row.d:'2000-01-01')+'T00:00'})
  const value=decimalInput('amount')
  const operator=input('operator',{maxLength:20,value:ctx.book.username.length<=20?ctx.book.username:''})
  const owed=row.total==null?null:row.total-paySum(row)
  const fill=owed>0&&button('填入剩余 '+money(owed),()=>{value.value=decimal(owed,2);page.dirty=true},'plain')
  choices.onchange=()=>{bank.hidden=sell||choices.value!=='银行转账'}
  choices.onchange()
  const contents=[box(title(row.id),text(direction(ctx.book,row)),text(settlement(row),'lead'),
    detail([sell?'应收':'应付',row.total==null?'未定价':money(row.total)],[sell?'已收':'已付',money(paySum(row))]),
    note('只记实际收付款，不改变存料克重。')),
    box(field(sell?'本次实收（元）':'本次实付（元）',value,'最多两位小数'),fill,
      field(verb+'方式',choices),bank,field(verb+'时间',date,'请按账本时间填写。'),
      field('经办人',operator,'填写 1 至 20 字的简称。操作记录会另记登录身份。'))]
  const page=editor(ctx,{name:'登记'+verb,contents,accept:'核对'+verb,prepare:async b=>{
    const cents=amount(value.value)
    need(/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/.test(date.value),'请填写完整的日期和时间。','time')
    const when=day(date.value.slice(0,10),'time')
    need(!sell||when>=row.d,'收款日期不能早于销售日期。','time')
    const time=date.value.replace('T',' ')
    const item={amount:cents,time,by:operator.value.trim()}
    need(item.by&&item.by.length<=20,'请填写 1 至 20 字的经办人简称。','operator')
    if(sell)item.to=choices.value
    else if(bank.hidden)item.method=choices.value
    else{
      item.from=from.value.trim();item.to=to.value.trim()
      need(item.from.length>=5,'请填写 5 至 70 字的付款账户说明。','payer')
      need(item.to.length>=5,'请填写 5 至 70 字的收款账户说明。','payee')
    }
    const {current,lines}=await latest(ctx,b,row)
    const gap=current.total==null?null:current.total-paySum(current)-cents
    need(!sell||gap>=0,'本次实收超过剩余金额。'+settlement(current)+'。','amount')
    lines.push([sell?'本次实收':'本次实付',money(cents)],[verb+'方式',choices.value],[verb+'时间',time],['经办人',item.by])
    if(!bank.hidden)lines.push(['账户',item.from+' → '+item.to])
    lines.push(['登记后',gap==null?'未定价':gap===0?'已结清':gap<0?'多付 '+money(-gap):
      (sell?'待收 ':'待付 ')+money(gap)])
    return {title:'核对'+verb,accept:'确认登记'+verb,saved:'已登记'+verb,
      cmd:{action:'payment',reference:row.id,payment:item},lines,original:current,
      similar:current.pays.some(p=>p.amount===cents&&p.time?.startsWith(when+' '))&&
        '这张单当天已有一笔同额'+verb+'。请核对，确实是另一笔再确认。',
      warning:gap!=null&&gap<0?'这笔记完会多付，请再次核对实际付出的金额。':''}
  }})
}

export function voidRow(ctx,row){
  const reason=input('reason',{maxLength:200})
  editor(ctx,{name:'作废这张单',accept:'核对作废影响',
    contents:box(title(row.id),text(direction(ctx.book,row)),field('作废原因',reason),
      text('作废将撤销整张单据对账本的影响。只缺图片或付款记录，请返回原单补记。','attention')),
    prepare:async b=>{
      need(canManage(b),'当前身份不能作废单据。')
      need(reason.value.trim(),'请填写作废原因。','reason')
      const {current,lines}=await latest(ctx,b,row)
      lines.push(...changes(b,current,-1))
      if([0,5].includes(current.t))
        lines.push(['原单总额',current.total==null?'未定价':money(current.total)],['已收付',money(paySum(current))])
      lines.push(['作废原因',reason.value.trim()])
      return {title:'确认作废这张单',accept:'确认作废',saved:'原单已作废',
        cmd:{action:'void',reference:row.id,reason:reason.value.trim()},lines,original:current,
        warning:'原单和凭证保留，相关款项退出汇总。作废不会退回实际款项。'}
    }})
}

function dataUrl(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=reader.onabort=()=>reject(Object.assign(Error('读取图片失败，请重新选择。'),{display:true}))
    reader.onload=()=>resolve(reader.result)
    reader.readAsDataURL(file)
  })
}
export function attach(ctx,row,index){
  const label=index===-1?'业务单':'第 '+(index+1)+' 笔'+(row.t===5?'收款':'付款')
  const target=index===-1?label:label+' · '+money(row.pays[index].amount)+' · '+row.pays[index].time
  const kind=index===-1?kinds[row.t]:row.t===5?'收款':'付款'
  const picker=input('images',{type:'file',accept:'image/jpeg,image/png,image/webp',multiple:true})
  const previews=h('div',{class:'previews'})
  const files=[]
  const free=pic=>URL.revokeObjectURL(pic.url)
  function draw(){
    previews.replaceChildren(...files.map((item,i)=>group(
      h('img',{src:item.url,alt:'第 '+(i+1)+' 张凭证预览'}),
      note('第 '+(i+1)+' 张　'+Math.ceil(item.file.size/1024)+' KB'),
      button('移除第 '+(i+1)+' 张',()=>{free(item);files.splice(i,1);draw()},'plain'))))
    page.dirty=files.length>0
  }
  function choose(){
    const added=Array.from(picker.files)
    picker.value=''
    if(!added.length)return
    try{
      need(added.length+files.length<=9,'一次最多选 9 张，请分次添加。','images')
      const existing=files.map(p=>p.file)
      let total=existing.reduce((n,f)=>n+f.size,0)
      for(const f of added){
        need(f.size&&f.size<=10*1024*1024&&['image/jpeg','image/png','image/webp'].includes(f.type),
          '请选择 PNG、JPEG 或静态 WebP，每张不超过 10 MB。','images')
        need(!existing.some(p=>p.name===f.name&&p.size===f.size&&p.lastModified===f.lastModified),
          '已选过这张图片，请检查预览。','images')
        total+=f.size
        existing.push(f)
      }
      need(total<=23*1024*1024,'图片总量过大，请分次添加。','images')
      for(const f of added)files.push({file:f,url:URL.createObjectURL(f)})
      ctx.tell('')
      draw()
    }catch(e){ctx.problem(e)}
  }
  picker.onchange=choose
  const page=editor(ctx,{name:'添加凭证',contents:box(title(row.id+' · '+target),
    field('选择凭证原图',picker,'可分次添加，每次最多 9 张，每张不超过 10 MB。'),previews,
    note('请核对原图归属和隐私信息。确认后才会上传，预览不会替代原件。')),
    accept:'核对凭证',clean:()=>{files.forEach(free);files.length=0;previews.replaceChildren()},
    prepare:async b=>{
      need(files.length,'请先选择凭证原图。','images')
      const {current,lines}=await latest(ctx,b,row)
      need(index===-1||current.pays[index]?.time===row.pays[index]?.time&&
        current.pays[index]?.amount===row.pays[index]?.amount,'收付记录已变化，请核对原单。')
      const images=[]
      for(const item of files)images.push({type:kind+'凭证',src:'文件',bytes:await dataUrl(item.file)})
      lines.push(['归属',target],['本次添加',images.length+' 张原图'])
      return {title:'核对凭证',accept:'确认添加凭证',saved:'已添加凭证',lines,
        cmd:{action:'attach',reference:row.id,payment:index,files:images},original:current}
    }})
}
