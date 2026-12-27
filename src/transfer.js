// Drop access codes and closures holding the session key when dismissed by
// Android back, Escape or the close button, just as on explicit disconnect.
dlg.addEventListener('close',()=>{
  if(!dlg.open&&($('cloudKey')||dlg.querySelector('.upload-book')))dlg.replaceChildren()
})
function transferPanel(){
  return '<div class="block"><h3>换机与跨端备份</h3><p class="note">便携文件含账本和原图，最多 32 MiB，未加密。恢复会替换本机账本，请先导出当前数据。</p>'+
    btn('导出便携备份','exportPortable()','action')+
    btn('核验便携备份 · 不恢复',"$('verifyBook').click()",'action')+
    '<input hidden type="file" id="verifyBook" onchange="importPortable(this,true)">'+
    btn('从便携备份恢复',"$('importBook').click()",'action')+
    '<input hidden type="file" id="importBook" onchange="importPortable(this)">'+
    (GoldNative.service&&serviceConfig.backups!==false?btn('云备份与恢复 · 开通或登录','cloudLogin()','action primary'):'')+
    '<div id="transferState" class="note" role="status"></div></div>'
}
async function transferTask(message,task){
  if(!local||writing||exporting)return
  exporting=true;dlg.inert=true
  const status=$('transferState')
  status.textContent=message
  try{return await task(status)}
  catch(e){
    status.textContent='未完成。'+(e.message==='conflict'?'账本已更新，请重新连接或刷新。':e.name==='OperationError'?'无法解密，请核对备份码和文件。':
      e.name==='AbortError'?'操作取消或超时。':e.name==='Error'?e.message:'请检查网络、文件格式及剩余空间。')
  }finally{exporting=false;dlg.inert=false}
}
function exportPortable(){
  return transferTask('正在整理账本和原图…',async status=>{
    const bytes=await GoldNative.packBook(await activeStore(),revision)
    await GoldNative.savePortable(bytes)
    status.textContent='已请求导出。保存后点「核验便携备份」，选回刚保存的 .goldbook 文件。'
  })
}
async function importPortable(input,verifyOnly=false){
  const file=input.files[0]
  input.value=''
  if(!file||!dlg.open||!input.isConnected||serverOnly)return
  const result=await transferTask('正在校验便携备份…',async()=>{
    if(file.size>GoldNative.fileLimit)throw Error('便携文件超过 32 MiB')
    const bytes=await file.arrayBuffer()
    let parsed
    try{parsed=await GoldNative.unpackBook(bytes)}
    catch(e){throw Error((e.name==='Error'?e.message:'无法读取便携备份，请选择完整的 .goldbook 文件。')+' 本机账本未改动。')}
    if(verifyOnly)parsed.matches=await GoldNative.matchesPortable(await activeStore(),revision,parsed.book)
    return parsed
  })
  if(!result||!dlg.open||!input.isConnected)return
  if(!verifyOnly)return previewPortable(result)
  if(result.matches)rememberBackup('便携备份')
  const summary=result.summary
  pop('便携备份核验','<div class="summary"><h3>文件校验通过</h3>'+
    kv('备份时间',new Date(result.created).toLocaleString('zh-CN'))+kv('流水',summary.rows+' 笔')+
    kv('收付款',summary.payments+' 笔')+kv('原图',summary.images+' 张')+kv('全账净结存',grams(summary.net)+' 克')+'</div>'+
    '<p class="notice">'+(result.matches?'与本机当前版本一致。'+(summary.images?'已逐张比对原图。':''):'与本机当前版本不同，可能是旧备份或另一本账。未更新核验记录。')+
    '本机账本未改动。</p><p class="note">换机前请在空白设备试恢复，核对结存和原图。</p>',
    btn('返回账本管理','manage()','primary grow'))
}
function previewPortable({book,created,summary}){
  const s=summary
  unifyDirectory(book.directory,book.opening)
  const cards=book.directory.profiles.filter(p=>p?.stock).length,parties=book.directory.profiles.filter(p=>p&&p.type!=='本店').length
  formOpen('确认恢复账本','<div class="summary full">'+kv('备份时间',new Date(created).toLocaleString('zh-CN'))+
    kv('存料卡',cards+' 张')+kv('流水',s.rows+' 笔')+kv('往来方',parties+' 个')+kv('收付款记录',s.payments+' 笔')+kv('原图',s.images+' 张')+
    kv('全账净结存',grams(s.net)+' 克')+'</div><p class="notice full">将替换本机的 '+data.length+' 笔流水及全部存料卡、往来方和原图。不会合并，成功后无法撤销。</p>'+
    '<label class="accept full"><input required type="checkbox">我已保存需要保留的数据，确认替换本机账本。</label>',async()=>{
      if(!local||writing||exporting)return
      writing=true;dlg.inert=true
      try{
        const store=await GoldNative.open()
        await store.replace(book,revision)
      }catch(e){
        return fail(e.message==='conflict'?'账本已更新，请重新打开后再恢复。':'未能替换账本，请检查文件及剩余空间。')
      }finally{writing=false;dlg.inert=false}
      forgetBackup()
      revision++
      data=book.rows;directory=book.directory;acc=directory.names;opening=book.opening
      date=today();selection=[];nameQuery='';staged=[];reset();render();dlg.close();toast('账本已恢复到本机')
    },'manage()','确认替换并恢复')
}
function cloudLogin(){
  if(!GoldNative.service||!local)return
  formOpen('连接云备份','<div class="summary full">输入自己的备份码。请妥善保管，持码人可读写该账户的云备份，遗失无法找回。</div>'+
    btn('首次使用 · 凭邀请码注册','registerCloud()','full action')+
    field('cloudKey','备份码','password','required autocomplete="off" spellcheck="false"',true)+
    '<p class="note full">本机账本独立保存。连接只查看备份列表，上传和恢复需手动操作。请在自己的设备上使用。</p><div class="note full" role="status" id="transferState"></div>',async()=>{
      const session=await transferTask('正在连接…',async()=>{
        const client=await GoldNative.service.connect(val('cloudKey'))
        return {client,...await client.list()}
      })
      if(session)cloudList(session)
    },'manage()','查看备份')
}
function registerCloud(){
  if(!GoldNative.service||!local)return
  const code=GoldNative.service.generateKey()
  formOpen('开通云备份',
    field('invite','一次性邀请码','text','required autocomplete="off" maxlength="32" placeholder="由服务方提供"',true)+
    '<div class="summary full">本机生成的备份码仅显示一次，请单独保存到其他安全位置。换机恢复需要此码，遗失无法找回，切勿发给他人。</div>'+
    field('cloudKey','备份码（点选后复制）','text','readonly autocomplete="off" spellcheck="false" onclick="this.select()" value="'+esc(code)+'"',true)+
    '<button id="copyKey" type="button" class="full">复制备份码</button>'+
    '<label class="accept full"><input required type="checkbox">我已在设备之外妥善保存备份码，了解持码人可以读写云备份。</label>'+
    '<p class="note full">注册仅创建云账户，不上传账本。平台记录开通时间，备份后可见上传时间与大小。</p><div class="note full" role="status" id="transferState"></div>',
    async()=>{
      const result=await transferTask('正在开通…',async()=>{
        const invite=val('invite')
        if(!/^[a-f0-9]{32}$/.test(invite))throw Error('请核对邀请码。')
        const client=await GoldNative.service.connect(code)
        const {id}=await GoldNative.service.register(invite,code)
        return {client,owner:id,copies:[]}
      })
      if(result){cloudList(result);$('transferState').textContent='账户已开通。本机账本尚未上传。'}
    },'cloudLogin()','确认开通')
  $('copyKey').onclick=async e=>{
    const b=e.currentTarget
    try{await navigator.clipboard.writeText(code);b.textContent='已复制，请妥善保管'}
    catch{$('cloudKey').focus();$('cloudKey').select();b.textContent='已选中，请手动复制'}
  }
}
function cloudList({client,owner,copies}){
  pop('云备份 · 账户 #'+esc(owner),
    '<div class="summary">上传完整账本、原图及操作记录。先在本机加密，云端仅保留最近 5 份。不会自动同步或合并。'+
    btn('备份本机账本到云端','', 'primary action upload-book')+'</div><div id="transferState" role="status" class="note"></div>'+
    '<div class="block"><h3>选择要恢复的备份</h3>'+
    (copies.map(item=>'<button class="action restore-copy">'+esc(new Date(item.created).toLocaleString('zh-CN'))+' · '+(item.size/1024).toFixed(1)+' KiB ›</button>').join('')||'<p class="note">暂无云备份</p>')+'</div>',
    btn('断开并返回','manage()','primary grow'))
  dlg.querySelector('.upload-book').onclick=async()=>{
    const result=await transferTask('正在整理和加密原图…',async status=>{
      const bytes=await GoldNative.packBook(await activeStore(),revision)
      status.textContent='正在上传，完成后请核对时间…'
      const {id}=await client.upload(bytes)
      status.textContent='已上传，正在读回核验…'
      try{
        const restored=new Uint8Array(await client.download(id))
        if(restored.length!==bytes.length||!restored.every((n,i)=>n===bytes[i]))throw Error()
      }catch{throw Error('已上传，但未能读回核验。请重新连接检查备份。')}
      rememberBackup('云备份')
      status.textContent='已核验，正在刷新列表…'
      return client.list()
    })
    if(result){cloudList({client,...result});$('transferState').textContent='云备份已保存并通过读回核验。'}
  }
  dlg.querySelectorAll('.restore-copy').forEach((button,i)=>{
    button.onclick=async()=>{
      const result=await transferTask('正在下载、解密并校验…',async()=>GoldNative.unpackBook(await client.download(copies[i].id)))
      if(result)previewPortable(result)
    }
  })
}
