// Drop access codes and closures holding the session key when dismissed by
// Android back, Escape or the close button, just as on explicit disconnect.
dlg.addEventListener('close',()=>{
  if(!dlg.open&&($('cloudKey')||dlg.querySelector('.upload-book')))dlg.replaceChildren()
})
function transferPanel(){
  return '<div class="block"><h3>换机与跨端备份</h3><p class="note">便携文件含账本和原图，最多 32 MiB，未加密。恢复会替换本机账本，请先导出当前数据。</p>'+
    btn('导出便携备份','exportPortable()','action')+
    '<label class="upload">导入便携备份<input hidden type="file" id="importBook" onchange="importPortable(this)"></label>'+
    (GoldNative.service&&serviceConfig.backups!==false?btn('云备份与恢复','cloudLogin()','action primary'):'')+
    '<div id="transferState" class="note" role="status"></div></div>'
}
async function transferTask(message,task){
  if(!local||writing||exporting)return
  exporting=true;dlg.inert=true
  const status=$('transferState')
  status.textContent=message
  try{return await task(status)}
  catch(e){
    status.textContent='未完成。'+(e.name==='OperationError'?'无法解密，请核对备份码和文件。':
      e.name==='AbortError'?'操作取消或超时。':e.name==='Error'?e.message:'请检查网络、文件格式及剩余空间。')
  }finally{exporting=false;dlg.inert=false}
}
function exportPortable(){
  return transferTask('正在整理账本和原图…',async status=>{
    const bytes=await GoldNative.packBook(await GoldNative.open(),revision)
    await GoldNative.savePortable(bytes)
    status.textContent='已请求导出，请在目标位置核实文件。'
  })
}
async function importPortable(input){
  const file=input.files[0]
  input.value=''
  if(!file)return
  const result=await transferTask('正在校验便携备份…',async()=>{
    if(file.size>GoldNative.fileLimit)throw Error('便携文件超过 32 MiB')
    return GoldNative.unpackBook(await file.arrayBuffer())
  })
  if(result)previewPortable(result)
}
function previewPortable({book,created,summary}){
  const s=summary
  formOpen('确认恢复账本','<div class="summary full">'+kv('备份时间',new Date(created).toLocaleString('zh-CN'))+
    kv('供应商',s.accounts+' 家')+kv('流水',s.rows+' 笔')+kv('打款记录',s.payments+' 笔')+kv('原图',s.images+' 张')+
    kv('全账净结存',grams(s.net)+' 克')+'</div><p class="notice full">将替换本机的 '+data.length+' 笔流水及全部供应商和原图。不会合并，成功后无法撤销。</p>'+
    '<label class="accept full"><input required type="checkbox">我已保存需要保留的数据，确认替换本机账本。</label>',async()=>{
      if(!local||writing||exporting)return
      writing=true;dlg.inert=true
      try{
        const store=await GoldNative.open()
        await store.replace(book,revision)
      }catch(e){
        return fail(e.message==='conflict'?'账本已更新，请重新打开后再恢复。':'未能替换账本，请检查文件及剩余空间。')
      }finally{writing=false;dlg.inert=false}
      revision++
      data=book.rows;directory=book.directory;acc=directory.names;opening=book.opening
      date=today();selection=[];nameQuery='';staged=[];reset();render();dlg.close();toast('账本已恢复到本机')
    },'manage()','确认替换并恢复')
}
function cloudLogin(){
  if(!GoldNative.service||!local)return
  formOpen('连接云备份','<div class="summary full">输入控制台签发的备份码。请妥善保管，持码人可读取该账户的备份，遗失无法找回。</div>'+
    field('cloudKey','备份码','password','required autocomplete="off" spellcheck="false"',true)+
    '<p class="note full">本机账本独立保存。连接只查看备份列表，上传和恢复需手动操作。请在自己的设备上使用。</p><div class="note full" role="status" id="transferState"></div>',async()=>{
      const session=await transferTask('正在连接…',async()=>{
        const client=await GoldNative.service.connect(val('cloudKey'))
        return {client,...await client.list()}
      })
      if(session)cloudList(session)
    },'manage()','查看备份')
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
      const bytes=await GoldNative.packBook(await GoldNative.open(),revision)
      status.textContent='正在上传，完成后请核对时间…'
      await client.upload(bytes)
      status.textContent='已上传，正在刷新列表…'
      return client.list()
    })
    if(result){cloudList({client,...result});$('transferState').textContent='云备份已保存。'}
  }
  dlg.querySelectorAll('.restore-copy').forEach((button,i)=>{
    button.onclick=async()=>{
      const result=await transferTask('正在下载、解密并校验…',async()=>GoldNative.unpackBook(await client.download(copies[i].id)))
      if(result)previewPortable(result)
    }
  })
}
