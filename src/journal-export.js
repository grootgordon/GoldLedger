// The same trade identity as 往来明细. A storage card is never proof of a sale.
function exportJournal(party=null,pick=false,manageReturn=false){
  if(writing||switching||exporting||party!==null&&!isParty(party))return
  const single=party!==null
  const back=single?'partyDetail('+party+')':pick?'partyList()':manageReturn?'manage()':'dlg.close()'
  if(masked){
    pop('导出流水','报表会显示克重和金额。请先确认可以显示数字。',btn('取消',back)+
      btn('显示数字并继续','masked=false;render();exportJournal('+[String(party),pick,manageReturn]+')','primary grow'))
    return
  }
  const start=data.reduce((first,r)=>r.d<first?r.d:first,date)
  const days='required max="'+currentDay()+'" value="'
  const ids=partyIds(),chosen=new Set()
  pop('导出流水','<div class="grid report-options">'+
    (single?'<div class="summary full"><h3>'+displayName(party)+'</h3>'+partyType(party)+' · 往来流水</div>':
      '<label class="full">导出范围<select id="exportScope"><option value="all">全账流水 · 所有业务</option><option value="pick" '+(pick?'selected':'')+'>指定往来方 · 每家一份</option></select></label>')+
    field('exportFrom','起始日','date',days+start+'"')+field('exportTo','截止日','date',days+date+'"')+
    '<label class="full">文件格式<select id="exportFormat"><option value="xlsx">Excel 表格（.xlsx）</option><option value="csv">CSV 文本（.csv）</option></select></label>'+
    '<label id="exportImageLine" class="full row report-check"><input type="checkbox" id="exportImages">附带凭证图片（导出前可逐张核对）</label>'+
    '<label id="exportTransferLine" class="full row report-check"><input type="checkbox" id="exportTransfers">同时列出与对方的转存</label>'+
    '<label class="full row report-check"><input type="checkbox" id="exportVoid" '+(!single&&!pick?'checked':'')+'>包含已作废单据并标明状态</label></div>'+
    '<section id="exportPeople" hidden><div class="bar wrap"><h3>选择往来方</h3><span id="exportCount"></span></div>'+
    '<div class="row"><input class="grow" id="exportSearch" type="search" placeholder="名称、拼音或首字母" aria-label="查找往来方">'+
    '<select id="exportType" aria-label="往来方类型"><option value="">全部类型</option><option>公司</option><option>个人</option><option>未分类</option></select></div>'+
    '<div class="bar">'+btn('全选匹配项','','plain compact')+btn('清空选择','','plain compact')+'</div><div id="exportList"></div></section>'+
    '<div class="summary" id="exportPreview" role="status"></div><p class="note" id="exportNote"></p><p class="note" id="exportPrivacy"></p>'+
    '<p id="exportState" role="status"></p>',
    btn('返回',back)+'<button class="primary grow" id="exportSave">导出 Excel</button>')
  const scope=$('exportScope'),format=$('exportFormat'),includeVoid=$('exportVoid')
  const images=$('exportImages'),transfers=$('exportTransfers')
  const selected=()=>single||scope.value==='pick'
  const list=$('exportList'),state=$('exportState'),save=$('exportSave')
  let rows=[],byParty=new Map(),matches=[],validRange=false
  function selectedIds(){
    return single?[party]:ids.filter(i=>chosen.has(i)&&byParty.has(i))
  }
  function preview(){
    state.textContent=''
    const selectedParties=selectedIds()
    const count=selected()?selectedParties.reduce((sum,i)=>sum+(byParty.get(i)?.length||0),0):rows.length
    const multiple=selected()&&selectedParties.length>1
    const file=format.value==='xlsx'?'Excel':'CSV'
    const withImages=file==='Excel'&&images.checked
    $('exportImageLine').hidden=file!=='Excel'
    $('exportPrivacy').textContent=withImages?'文件未加密。截图内的聊天、姓名和账号也会显示，请核对后再分享。':
      (file==='CSV'?'CSV 仅支持文字和数字。如需附图，请选择 Excel。':'默认不含凭证图片。')+'文件未加密，请核对收件人。'
    $('exportCount').textContent='已选 '+selectedParties.length+' 家'
    save.disabled=!validRange||!count
    save.textContent=withImages?'核对图片并导出':multiple?'打包导出 '+selectedParties.length+' 份':'导出 '+file
    $('exportPreview').textContent=!validRange?'请核对起始日和截止日。':
      !single&&selected()&&!selectedParties.length?'请选择有对应流水的往来方。':
      !count?'所选期间没有符合条件的流水。':
      (local?'':'示例账本 · ')+count+(multiple&&transfers.checked?' 行明细 · ':' 笔流水 · ')+(multiple?selectedParties.length+' 份 '+file+'，打包为 ZIP':'1 份 '+file)
    $('exportNote').textContent=(selected()?(transfers.checked?'列出与对方的买卖和转存。同一笔转存会列在双方各自的表中。':'仅列与对方的采购和销售。')+'省略存料卡名称和内部备注。':'按业务日期导出全部业务，含存料卡和备注，不受首页搜索或筛选影响。')+
      (file==='Excel'?'附所列单据截至期末的收付款明细。':'每单一行，显示截至截止日的累计收付。')+
      (multiple?'解压后请逐份发送，勿把整个压缩包发给单个往来方。':'')
  }
  function drawPeople(){
    const q=val('exportSearch').toLowerCase().replace(/\s/g,''),type=val('exportType')
    matches=ids.filter(i=>(!type||partyType(i)===type)&&partyMatches(i,q))
    list.innerHTML=matches.map(i=>{
      const n=byParty.get(i)?.length||0
      return '<div class="row"><label class="row grow report-check"><input type="checkbox" value="'+i+'" '+(chosen.has(i)?'checked ':'')+(n?'':'disabled')+'>'+
        '<span class="grow">'+displayName(i)+'<small>'+partyType(i)+(activeParty(i)?'':' · 已停用')+' · '+n+' 笔</small></span></label>'+
        (n?'<button type="button" class="plain compact" data-only="'+i+'" aria-label="单独导出'+displayName(i)+'">单独导出</button>':'')+'</div>'
    }).join('')||'<p class="note">没有匹配的往来方</p>'
    preview()
  }
  function update(){
    const from=val('exportFrom'),to=val('exportTo')
    validRange=!!from&&!!to&&from<=to&&to<=currentDay()
    rows=validRange?ordered(to).filter(r=>r.d>=from&&(includeVoid.checked||!r.voided)):[]
    $('exportTransferLine').hidden=!selected()||single&&!isStock(party)
    byParty=new Map()
    for(const r of rows){
      const partners=r.t===1&&selected()&&transfers.checked?[r.a,r.b]:[tradeParty(r)]
      for(const id of partners){
        if(id==null||!isParty(id))continue
        if(!byParty.has(id))byParty.set(id,[])
        byParty.get(id).push(r)
      }
    }
    for(const id of chosen)if(!byParty.has(id))chosen.delete(id)
    $('exportPeople').hidden=single||!selected()
    if($('exportPeople').hidden)preview()
    else drawPeople()
  }
  function reportRow(r,partyId,proofs){
    const i=partyId??tradeParty(r)
    const {id,d,t,w,price,total,direct,material,voided}=r
    const pays=r.pays.map((p,j)=>({sequence:j+1,amount:p.amount,time:p.time,method:p.method,to:t===5?p.to:null}))
    const row={id,d,t,w,price,total,direct,material,voided:!!voided,pays,note:selected()?null:r.note,
      transferDirection:t===1&&selected()?(i===r.a?'从对方转出':'转入对方'):'',
      partner:i==null?null:acc[i],type:i==null?null:partyType(i),
      source:selected()?null:t===1?acc[r.a]:t>=3?acc[r.b]:null,
      destination:!selected()&&t<=2?acc[r.b]:null}
    if(images.checked&&format.value==='xlsx'){
      const label=(row.partner?row.partner+' · ':'')+id+' · '+(row.transferDirection||kinds[t])+(voided?'（作废）':'')
      const add=(files,target,part)=>{
        for(const file of files)if(local||file.asset||file.url)proofs.push({file,target,label:label+part})
      }
      add(r.files,row,'')
      r.pays.forEach((p,j)=>{
        if(p.time.slice(0,10)<=val('exportTo'))add(p.files,pays[j],' · 第 '+(j+1)+' 笔'+(t===5?'收款':'付款'))
      })
    }
    return row
  }
  async function download(only=null){
    if(!validRange||exporting||writing||masked||!dlg.open||!save.isConnected)return
    if($('proofReview'))return
    const groups=selected()?(only===null?selectedIds():[only]).map(i=>({partyId:i,party:acc[i],rows:byParty.get(i)})):[{rows}]
    if(!groups.length||groups.some(g=>!g.rows?.length))return
    const proofs=[]
    for(const group of groups)group.rows=group.rows.map(r=>reportRow(r,group.partyId,proofs))
    let approved=[]
    if(images.checked&&format.value==='xlsx'){
      if(!proofs.length){
        state.textContent='所选流水没有可附带的图片。请取消勾选后导出表格。'+(local?'':'示例占位图不属于已上传的凭证。')
        state.scrollIntoView({block:'nearest'})
        return
      }
      approved=await reviewPictures(proofs)
      if(!approved||!dlg.open||!save.isConnected)return
    }
    exporting=true;dlg.inert=true
    state.textContent='正在生成文件…'
    try{
      if(approved.length){
        state.scrollIntoView({block:'nearest'})
        await embedPictures(approved,state)
      }
      const file=GoldNative.makeReport({groups,includeImages:approved.length>0,from:val('exportFrom'),to:val('exportTo'),format:format.value,demo:!local})
      const result=await GoldNative.saveReport(file)
      state.textContent=result?.cancelled?'已取消导出。':(result?.verified?'已保存并核验文件。':'已请求导出，请核实保存位置。')+file.name
    }catch(error){
      state.textContent=error.message==='image-limit'?'所选图片压缩后超过 24 MB，请减少勾选或分段导出。':
        error.message?.startsWith('无法读取凭证')?error.message:
        error.message==='row-limit'?'超过 Excel 行数上限，请缩短日期范围。':
        error.message==='cell-limit'?'个别单元格文字过长，请改用 CSV。':'导出未完成，请检查保存位置或剩余空间后重试。'
    }finally{
      exporting=false;dlg.inert=false
      state.scrollIntoView({block:'nearest'})
    }
  }
  $('exportFrom').onchange=$('exportTo').onchange=includeVoid.onchange=update
  if(scope)scope.onchange=()=>{includeVoid.checked=!selected();update()}
  transfers.onchange=update
  images.onchange=preview
  format.onchange=()=>{if(format.value!=='xlsx')images.checked=false;preview()}
  $('exportSearch').oninput=$('exportType').onchange=drawPeople
  const [selectAll,clear]=$('exportPeople').querySelectorAll('button')
  selectAll.onclick=()=>{for(const i of matches)if(byParty.has(i))chosen.add(i);drawPeople()}
  clear.onclick=()=>{chosen.clear();drawPeople()}
  list.onchange=e=>{const id=Number(e.target.value);if(e.target.checked)chosen.add(id);else chosen.delete(id);preview()}
  list.onclick=e=>{if(e.target.dataset.only!=null)return download(Number(e.target.dataset.only))}
  save.onclick=()=>download()
  update()
}

// Read one attachment at a time. Re-encode only the report copy so the
// workbook never includes file metadata or depends on a local image URL.
async function reportPicture(file,edge){
  const url=file.asset?await (await activeStore()).getImage(file):file.url
  if(!url||!(/^(?:data:image\/(?:jpeg|png|webp);base64,|blob:)/.test(url)))throw Error('image')
  const img=new Image(),canvas=document.createElement('canvas')
  try{
    img.src=url
    await img.decode()
    const ratio=Math.min(1,edge/Math.max(img.naturalWidth,img.naturalHeight))
    const width=canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio))
    const height=canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio))
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#fff'
    ctx.fillRect(0,0,width,height)
    ctx.drawImage(img,0,0,width,height)
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.91))
    if(blob?.type!=='image/jpeg')throw Error('image')
    return {blob,width,height}
  }finally{canvas.width=canvas.height=0;img.removeAttribute('src')}
}

// Only the original dialog owns the date and party selection. This temporary
// review lets users omit unrelated messages from a particular recipient's file.
function reviewPictures(items){
  const panel=document.createElement('dialog')
  panel.id='proofReview'
  panel.setAttribute('aria-label','核对凭证图片')
  panel.innerHTML='<div class="bar dhead"><h2>核对凭证图片</h2><small id="proofCount"></small></div>'+
    '<div class="inside"><p class="notice">图片会嵌入 Excel。请取消勾选含无关聊天、账号或其他客户信息的图片。</p>'+
    '<div class="bar"><button id="proofAll" class="plain">全选</button><button id="proofNone" class="plain">清空选择</button></div>'+
    '<div id="proofItems"></div><div class="bar" id="proofPages"><button>上一页</button><small></small><button>下一页</button></div></div>'+
    '<div class="bar foot"><button id="proofCancel">返回</button><button class="primary grow" id="proofConfirm"></button></div>'
  document.body.append(panel)
  const list=$('proofItems'),pages=$('proofPages'),confirm=$('proofConfirm')
  const checked=new Set(items),size=6,urls=[]
  let page=0
  function recount(){
    $('proofCount').textContent='已选 '+checked.size+' / '+items.length
    confirm.textContent=checked.size?'导出含图表格':'仅导出表格'
  }
  function release(){for(const url of urls.splice(0))URL.revokeObjectURL(url)}
  async function draw(){
    release()
    recount()
    panel.scrollTop=0
    const start=page*size
    pages.hidden=items.length<=size
    pages.firstChild.disabled=page===0
    pages.lastChild.disabled=start+size>=items.length
    pages.querySelector('small').textContent=(page+1)+' / '+Math.ceil(items.length/size)
    const visible=items.slice(start,start+size)
    list.innerHTML=visible.map(({label,file},i)=>'<div class="proof-item"><label class="report-check row"><input type="checkbox" value="'+(start+i)+'" '+(checked.has(visible[i])?'checked':'')+'><span>'+esc(label)+'<small>'+esc(file.type)+'</small></span></label>'+
      '<button aria-label="放大或还原凭证" class="proof-thumb"><img alt="正在读取凭证"></button></div>').join('')
    const images=list.querySelectorAll('img')
    for(const [i,img] of images.entries()){
      if(!img.isConnected||!panel.open)return
      try{
        const {blob}=await reportPicture(visible[i].file,800)
        if(!img.isConnected||!panel.open)return
        img.src=URL.createObjectURL(blob)
        urls.push(img.src)
        img.alt='已选单据的凭证预览'
      }catch{img.alt='预览失败，请检查凭证或取消勾选'}
    }
  }
  return new Promise(resolve=>{
    function close(ok){
      panel.close()
      release()
      panel.remove()
      resolve(ok?items.filter(item=>checked.has(item)):null)
    }
    panel.oncancel=e=>{e.preventDefault();close(false)}
    $('proofCancel').onclick=()=>close(false)
    confirm.onclick=()=>close(true)
    list.onchange=e=>{
      const item=items[e.target.value]
      if(e.target.checked)checked.add(item)
      else checked.delete(item)
      recount()
    }
    list.onclick=e=>e.target.closest('.proof-thumb')?.classList.toggle('expanded')
    $('proofAll').onclick=()=>{items.forEach(item=>checked.add(item));draw()}
    $('proofNone').onclick=()=>{checked.clear();draw()}
    pages.firstChild.onclick=()=>{page--;draw()}
    pages.lastChild.onclick=()=>{page++;draw()}
    panel.showModal()
    draw()
  })
}

async function embedPictures(items,state){
  let total=0
  for(const [i,item] of items.entries()){
    state.textContent='正在处理凭证 '+(i+1)+' / '+items.length
    try{
      const {blob,width,height}=await reportPicture(item.file,2400)
      total+=blob.size
      if(total>24*1024*1024)throw Error('image-limit')
      const bytes=new Uint8Array(await blob.arrayBuffer())
      if(!item.target.pictures)item.target.pictures=[]
      item.target.pictures.push({bytes,width,height,type:item.file.type})
    }catch(error){
      if(error.message==='image-limit')throw error
      throw Error('无法读取凭证，未导出。请检查 '+item.label+' 或取消勾选这张图。')
    }
  }
}
