import { active, balance, canManage, canWrite, cards, checkRow, day, decimal, direction, grams,
  ids, kinds, money, need, netWeight, party, paySum, settlement, today } from './domain.mjs'
import { actions, badge, box, button, buttonLink, busyBar, confirmAction, dateField, detail, field, group, h,
  input, installFile, note, options, pairs, primary, select, submit, submitForm, text, title } from './ui.mjs'
import { workflow } from './workflow.mjs'
import { addCard, editCard, payment, voidRow, attach, opening } from './edit.mjs'

function rows(ctx,items){
  return h('div',{class:'entries'},items.slice().reverse().map(row=>
    button([
      h('span',{class:'entry-head'},h('strong',{},row.direct?'直送采购':kinds[row.t]),
        h('strong',{class:'metric'},grams(row.w))),
      h('span',{class:'route'},direction(ctx.book,row)),
      h('span',{class:'entry-foot'},h('small',{},row.d+' · '+row.id),badge(settlement(row),row.voided?'void':'')),
    ],()=>detailPage(ctx,row.i),'entry'+(row.voided?' muted':''))))
}

export function home(ctx){
  const node=group()
  let hidden=false
  const draw=()=>{
    const b=ctx.book
    const any=cards(b).length>0
    const stopped=!any&&b.directory.archived.some(i=>b.directory.profiles[i]?.stock)
    const net=netWeight(b.balances)
    const total=h('section',{class:'hero'},h('div',{class:'line'},title('全账净结存'),
      button(hidden?'显示数字':'隐藏数字',()=>{hidden=!hidden;draw()},'quiet')),
      text(hidden?'•••• 克':grams(net),'total'),
      !hidden&&net<0&&text(balance(net),'negative'),note('共 '+b.entries+' 张业务单，含停用卡结存'))
    const due=(label,value,status)=>button([h('span',{},label),h('strong',{class:'number'},hidden?'•••• 元':money(value)),
      h('small',{},'查看'+label+'单')],()=>journal(ctx,{status}),'stat')
    const todo=b.unpriced||b.overpaid?box(title('另需核对'),
      actions(b.unpriced>0&&button('未定价采购'+(hidden?'':' '+b.unpriced+' 笔'),()=>journal(ctx,{status:'unpriced'})),
        b.overpaid>0&&button('采购多付'+(hidden?'':' '+money(b.overpaid)),()=>journal(ctx,{status:'overpaid'}))),
      note('未定价和多付款另列，不抵销待收待付。')):null
    node.replaceChildren(h('div',{class:'summary'},total,
      actions(canWrite(b)&&primary(any?'记一笔':stopped?'添加存料卡':'添加第一张存料卡',()=>ctx.start()),button('进销存汇总',()=>report(ctx))),
      h('section',{class:'amounts'},due('待收',b.dueIn,'dueIn'),due('待付',b.dueOut,'dueOut'))),
      ...(stopped?[box(title('存料卡都已停用'),text('原有结存和流水仍在。'+(canManage(b)?'可以在编辑档案中恢复使用。':'')),
        button('查看已停用卡',()=>directory(ctx,'stopped')))]:!any?[box(title('从存料卡开始'),text(canWrite(b)?'料放自己这里，建一张本店库存卡。放在别人那里，添加对方的存料卡。':'还没有存料卡，请管理者先建卡。'),
        canManage(b)&&note('请先核对原有存料。登记第一张单后，期初不能再改。'))]:[]),
      ...(b.postingMode&&b.workOpen?[b.role==='owner'?
        box(title('有单据等你核对'),primary('查看待处理',()=>workflow(ctx))):
        box(title(b.postingMode==='approval'?'审核通过后入账':b.postingMode==='review'?'先入账，后复核':'直接记账'),
          button('我的提交',()=>workflow(ctx)))]:[]),
      ...(todo?[todo]:[]),
      box(h('div',{class:'line'},title('最近流水'),button('查看全部',()=>journal(ctx),'plain')),
        !b.rows.length?note(canWrite(b)&&any?'还没有流水。点「记一笔」开始。':'还没有流水。'):
        hidden?note('数字已隐藏。'):rows(ctx,b.rows.slice(-6))))
  }
  const page={title:'首页',tab:0,node,update:draw,resume:draw}
  draw()
  ctx.show(page)
}

export function journal(ctx,defaults={}){
  const query=input('search',{type:'search',placeholder:'单号、名称或备注',maxLength:64})
  const kind=select('kind',[['','全部业务'],...kinds.map((t,i)=>[i,t])])
  const state=select('status',[['','全部状态'],['valid','有效'],['dueIn','待收'],['dueOut','待付'],
    ['unpriced','未定价'],['overpaid','多付'],['void','已作废']],defaults.status)
  const idsFor=()=>[['','所有档案'],...ids(ctx.book).map(i=>[i,ctx.book.directory.names[i]+(active(ctx.book,i)?'':'（停用）')])]
  const partyField=select('card',idsFor(),defaults.card)
  const from=dateField('from','',today()),to=dateField('to','',today())
  const filters=h('details',{open:Object.keys(defaults).length>0},h('summary',{},'业务、状态和日期'),
    pairs(field('业务',kind),field('状态',state)),field('存料卡或往来方',partyField),
    pairs(field('开始日期',from),field('结束日期',to)))
  const list=group()
  const progress=h('div',{role:'status'})
  let filter=defaults,cursors=[undefined],loading=null
  function load(next,preserve=false){
    const before=next.at(-1)
    loading=next
    progress.replaceChildren(busyBar('正在查找流水…'))
    return ctx.load(page,b=>ctx.api.search({...filter,revision:b.revision,limit:50,before}),(result,b)=>{
      const items=result.rows
      need(result.revision===b.revision&&Array.isArray(items)&&items.length<=50&&
        items.every((r,i)=>checkRow(b,r)&&r.i<(before??b.entries)&&(!i||r.i>items[i-1].i))&&
        (result.before===0||result.before>0&&items.length===50&&items[0].i===result.before),
        '流水分页不完整，请重新查找。')
      cursors=next
      const heading=title(items.length?'本页 '+items.length+' 笔':'没有找到符合条件的流水')
      list.replaceChildren(box(heading,
        items.length?note('按登记顺序从新到旧显示。'):note('可以换一个名称或调整日期、状态。'),
        rows(ctx,items),actions(before!==undefined&&button('回到最新',()=>load([undefined])),
          cursors.length>1&&button('较新一页',()=>load(cursors.slice(0,-1))),
          result.before>0&&button('较早一页',()=>load([...cursors,result.before])))))
      if(!preserve)heading.scrollIntoView({block:'start'})
    })
  }
  function find(){
    if(loading)return
    try{
      const chosen={}
      if(query.value.trim())chosen.q=query.value.trim()
      if(kind.value!=='')chosen.t=Number(kind.value)
      if(partyField.value!=='')chosen.card=Number(partyField.value)
      if(state.value)chosen.status=state.value
      if(from.value)chosen.from=day(from.value,'from')
      if(to.value)chosen.to=day(to.value,'to')
      need(!chosen.from||!chosen.to||chosen.from<=chosen.to,'开始日期不能晚于结束日期。','to')
      ctx.tell('')
      filter=chosen
      load([undefined])
    }catch(e){ctx.problem(e)}
  }
  function clear(){
    if(loading)return
    query.value=kind.value=state.value=partyField.value=from.value=to.value=''
    find()
  }
  function update(){
    options(partyField,idsFor(),partyField.value)
    if(filter.card!==undefined&&!ctx.book.directory.names[filter.card]){
      delete filter.card
      ctx.tell('原档案不可用，已取消该档案筛选。')
    }
    load([(loading||cursors).at(-1)],true)
  }
  const node=group(box(submitForm(find,field('查找流水',query),filters,
    actions(submit('查找'),button('清空筛选',clear),!ctx.reconciling&&button('进销存汇总',()=>report(ctx))))),progress,list)
  const page={title:ctx.reconciling?'核对上一笔':'流水',tab:1,node,update,
    loading:()=>{loading=null;progress.replaceChildren()},
    snapshotChanged:()=>{
      // The foreground sync will fetch the new book and rerun this filter.
      // Never use the previous page's cursor to start a new snapshot.
      cursors=[undefined]
      progress.replaceChildren(note('账本有更新，正在按原条件查找。'))
    },
    resume:()=>{
      if(page.version!==ctx.book.revision)update()
      else if(loading)load(loading,true)
    }}
  ctx.show(page)
  load([undefined],true)
}

export function directory(ctx,initial='card'){
  const search=input('name',{type:'search',placeholder:'输入名称',maxLength:48})
  const scope=select('scope',[['card','存料卡'],['party','往来方'],['stopped','已停用']],initial)
  const list=h('div',{class:'tiles'})
  const next=actions(canWrite(ctx.book)&&primary('添加存料卡',()=>addCard(ctx,{parent:page})),
    canWrite(ctx.book)&&button('添加往来方',()=>addCard(ctx,{parent:page,party:true})))
  let limit=50
  function draw(){
    const b=ctx.book,d=b.directory
    const range=scope.value==='card'?cards(b):scope.value==='party'?ids(b).filter(i=>party(b,i)):d.archived
    const items=range.filter(i=>d.names[i].toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()))
    list.replaceChildren(...items.slice(0,limit).map(i=>buttonLink(d.names[i],
      d.profiles[i].stock?balance(b.balances[i]):'只登记买卖',()=>cardPage(ctx,page,i),
      '编号 '+(i+1)+' · '+d.profiles[i].type+(active(b,i)?'':' · 已停用'))))
    if(items.length===0)list.append(note('没有符合条件的档案。'))
    if(items.length>limit)list.append(button('再看 50 个档案',()=>{limit+=50;draw()}))
  }
  const page={title:'存料卡',tab:2,node:group(box(pairs(field('查找名称',search),field('分类',scope)),next),list),
    update:draw,resume:draw}
  search.oninput=scope.onchange=()=>{limit=50;draw()}
  draw()
  ctx.show(page)
}

function cardPage(ctx,parent,i){
  const node=group()
  function draw(){
    const b=ctx.book,d=b.directory
    if(!d.names[i]){node.replaceChildren(note('该档案已移除。'));return}
    node.replaceChildren(box(title(d.names[i]),text('编号 '+(i+1)+' · '+d.profiles[i].type+(active(b,i)?'':' · 已停用')),
      d.profiles[i].stock?text(balance(b.balances[i]),'figure'):note('只登记买卖。'),
      actions(primary('查看关联流水',()=>journal(ctx,{card:i})),
        canManage(b)&&button('编辑档案',()=>editCard(ctx,i)),
        canManage(b)&&b.entries===0&&d.profiles[i].stock&&active(b,i)&&button('设置期初',()=>opening(ctx,i)))))
  }
  draw()
  ctx.show({title:'档案详情',tab:2,node,parent,update:draw,resume:draw})
}

export function detailPage(ctx,i){
  const node=group(busyBar('正在打开原单…'))
  const page={title:'原单详情',tab:1,node,parent:ctx.page,update:load,resume:load}
  function load(){
    if(page.version===ctx.book.revision)return
    ctx.load(page,b=>ctx.api.entry(b.revision,i),(r,b)=>{
      checkRow(b,r)
      const write=canWrite(b)&&!r.voided&&!ctx.reconciling
      const sell=r.t===5,verb=sell?'收款':'付款'
      function files(list,payment){
        const label=payment<0?'业务单':'第 '+(payment+1)+' 笔'+verb
        return group(list.length===0?note('还没有凭证。'):b.role==='viewer'?
          note('共 '+list.length+' 张凭证，当前身份不能查看原图。'):
          actions(list.map((f,k)=>button('查看原图 '+(k+1),()=>showProof(ctx,f,label,r.id),'',
            {'aria-label':label+' 查看原图 '+(k+1)}))),
          write&&actions(button('添加'+label+'凭证',()=>attach(ctx,r,payment))))
      }
      node.replaceChildren(box(h('div',{class:'line'},title((r.direct?'直送采购':kinds[r.t])+' · '+r.d),badge(settlement(r),r.voided?'void':'')),
        note('单号 '+r.id),text(grams(r.w),'figure'),text(direction(b,r)),
        r.material&&note('料型　'+r.material),r.note&&text('备注　'+r.note),r.voided&&text('作废原因　'+r.voided,'attention')))
      if(r.t===0||sell){
        const totals=[[sell?'应收':'应付',r.total==null?'未定价':money(r.total)],[sell?'已收':'已付',money(paySum(r))]]
        if(r.price!=null)totals.unshift(['单价',decimal(Math.round(r.price*10000),4)+' 元/克'])
        node.append(box(title(sell?'销售款':'采购款'),detail(...totals),
          write&&(!sell||paySum(r)<r.total)&&actions(primary('登记'+verb,()=>payment(ctx,r))),
          r.pays.map((p,k)=>h('section',{class:'payment'},h('h3',{},'第 '+(k+1)+' 笔'+verb+'　'+money(p.amount)),
            note(p.time+' · '+(sell?p.to:p.method||'银行转账')+' · '+p.by),
            !sell&&!p.method&&canManage(b)&&text(p.from+' → '+p.to),files(p.files,k)))))
      }
      node.append(box(title('业务凭证'),files(r.files,-1)),box(title('操作记录'),
        r.logs.map(([who,time,what])=>h('div',{class:'log'},text(what),note(who+' · '+time)))))
      if(write&&canManage(b))node.append(box(title('记错了这笔'),note('原单和凭证保留，收付和结存会重新计算。'),
        button('作废这张单',()=>voidRow(ctx,r),'outline-risk')))
    })
  }
  ctx.show(page)
  load()
}

function showProof(ctx,file,label,id){
  const page=ctx.page,epoch=ctx.presentation
  ctx.run('正在读取原图…',async()=>{
    const bytes=await ctx.api.getOriginal(file)
    if(!await ctx.checkPresentation(page,epoch)||!ctx.canPresent(page,epoch))return
    const src=URL.createObjectURL(bytes)
    const image=h('img',{alt:label+'原图',class:'proof',src})
    image.onerror=()=>ctx.tell('浏览器无法显示这张原图，请核对文件和图片格式。')
    const preview=h('div',{class:'preview'},image)
    const zoom=button('放大查看',()=>{
      const zoomed=preview.classList.toggle('zoom')
      zoom.textContent=zoomed?'还原大小':'放大查看'
    })
    const node=group(box(title(label),note(id+' · '+file.type),preview,actions(zoom),
      file.note&&text(file.note),note(file.time+' · '+file.who)))
    ctx.show({title:'凭证原图',tab:1,node,parent:ctx.page,clean:()=>{
      image.onerror=null;image.removeAttribute('src');URL.revokeObjectURL(src)
    }})
  })
}

export function report(ctx){
  const end=today(),start=end.slice(0,7)+'-01'
  const from=dateField('from',start,end),to=dateField('to',end,end)
  const output=group(),progress=h('div',{role:'status'})
  let selected=null
  const period=submitForm(find,pairs(field('开始日期',from),field('结束日期',to)),
    actions(submit('核对这段时间'),button('今天',()=>range(end,end)),button('本月',()=>range(start,end)),button('上月',()=>{
      const last=new Date(Date.parse(start)-86400000).toISOString().slice(0,10)
      range(last.slice(0,7)+'-01',last)
    })))
  const page={title:'进销存汇总',tab:ctx.page.tab,node:group(box(period),progress,output),parent:ctx.page,
    update:()=>{if(selected||progress.firstChild)find()},
    resume:()=>{if(progress.firstChild||selected&&selected.revision!==ctx.book.revision)find()},
    loading:()=>progress.replaceChildren()}
  function clear(){
    page.serial=(page.serial||0)+1
    output.replaceChildren()
    progress.replaceChildren()
    selected=null
  }
  from.oninput=to.oninput=clear
  function range(a,b){from.value=a;to.value=b;find()}
  function find(){
    clear()
    ctx.tell('')
    try{
      const range={from:day(from.value,'from'),to:day(to.value,'to'),revision:ctx.book.revision}
      need(range.from<=range.to,'开始日期不能晚于结束日期。','to')
      progress.replaceChildren(busyBar('正在汇总全账…'))
      ctx.load(page,()=>ctx.api.report(range),(r,b)=>{
        need(r.revision===range.revision&&r.from===range.from&&r.to===range.to&&
          r.counts.length===7&&r.weights.length===7&&[...r.counts,...r.weights,r.openingMg,r.closingMg,
            r.purchaseTotal,r.saleTotal,r.paid,r.received,r.unpriced,r.voided].every(Number.isSafeInteger),'汇总结果不完整，请重试。')
        selected=range
        output.replaceChildren(title(r.from+' 至 '+r.to),pairs(box(title('收发料'),
          detail(['期初',balance(r.openingMg)],...[0,5,1,2,3,4,6].map(t=>[kinds[t]+' '+r.counts[t]+' 笔',grams(r.weights[t])]),
            ['期末',balance(r.closingMg)]),note('转存只记一单，全账不变。已排除 '+r.voided+' 张作废单。')),
          box(title('买卖和收付'),detail(['采购应付',money(r.purchaseTotal)],['销售应收',money(r.saleTotal)],
            ['实际已付',money(r.paid)],['实际已收',money(r.received)]),
            note('实际收付按收付款日期统计，可能包含以前的单。未定价采购 '+r.unpriced+' 笔另列。'))))
        if(canManage(b))output.append(actions(button('导出期间流水（CSV）',download)))
      })
    }catch(e){ctx.problem(e)}
  }
  async function download(){
    const chosen=selected
    if(!chosen||!await confirmAction('导出期间流水',chosen.from+' 至 '+chosen.to+
      '，按业务日期选单，收付截至期末。文件没有加密，请妥善保管。','确认导出','取消',false)||
      !ctx.current||ctx.page!==page||selected!==chosen)return
    await ctx.run('正在导出期间流水…',async()=>{
      const chunks=[]
      const epoch=ctx.presentation
      let cursor,bytes=0
      do{
        const part=await ctx.api.exportPage({...chosen,before:cursor})
        if(!ctx.canPresent(page,epoch))return
        need(part.revision===chosen.revision&&typeof part.csv==='string'&&Number.isSafeInteger(part.before)&&part.before>=0&&
          (part.before===0||part.before<(cursor??ctx.book.entries))&&chunks.length<Math.max(1,Math.ceil(ctx.book.entries/1000)),
          '导出内容不完整，已停止下载。')
        const data=new TextEncoder().encode(part.csv)
        bytes+=data.byteLength
        need(bytes<=128*1024*1024,'所选期间流水过多，请缩短日期范围，分次导出。')
        chunks.push(data)
        cursor=part.before
      }while(cursor)
      need((await ctx.api.head()).revision===chosen.revision,'账本有更新，请重新核对后导出。')
      if(!ctx.canPresent(page,epoch))return
      installFile(new Blob(chunks),'text/csv;charset=utf-8','流水-'+chosen.from+'-'+chosen.to+'.csv')
      ctx.tell('已交给浏览器下载。请检查保存位置，妥善保管文件。','success')
    })
  }
  ctx.show(page)
  find()
}
