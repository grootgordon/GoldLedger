// A native menu owns only the choice. The original actions still validate
// and apply it. Never apply a late response to a different form or book.
let nativeMenuOpen=false
async function nativeMenu(anchor,options,apply,fallback){
  if(nativeMenuOpen||writing||switching)return
  if(!window.GoldNative?.choose)return fallback()
  const owner=anchor.closest('dialog'),book=local,card=account
  const current=()=>anchor.isConnected&&(owner?owner.open:!dlg.open)&&local===book&&account===card&&!writing&&!switching
  const rect=anchor.getBoundingClientRect()
  nativeMenuOpen=true
  let result
  try{
    result=await GoldNative.choose({...options,
      x:Math.min(1,Math.max(0,(rect.left+rect.width/2)/innerWidth)),
      y:Math.min(1,Math.max(0,(rect.top+rect.height/2)/innerHeight))})
  }catch{
    if(current())return fallback()
    return
  }finally{nativeMenuOpen=false}
  const index=result?.index
  if(current()&&Number.isInteger(index)&&index>=0&&index<options.items.length&&index!==options.selected)return apply(index)
}

function mountChoice(group,title,items,selected,apply){
  if(!window.GoldNative?.choose||!group)return
  group.querySelector('.choice-trigger')?.remove()
  const kindTitle=group.classList.contains('kind-grid')&&group.parentElement.querySelector('.kind-title')
  if(kindTitle)kindTitle.hidden=true
  const previous=[...group.children]
  for(const item of previous)item.hidden=true
  group.classList.add('choice-group')
  const button=document.createElement('button')
  button.type='button'
  button.className='choice-trigger'
  button.setAttribute('aria-haspopup','dialog')
  button.innerHTML='<span>'+esc(title)+'</span><strong>'+esc(items[selected]??'自定义')+'</strong>'+icon('next')
  button.onclick=()=>nativeMenu(button,{title,items,selected},apply,()=>{
    if(kindTitle)kindTitle.hidden=false
    button.remove()
    group.classList.remove('choice-group')
    for(const item of previous)item.hidden=false
    previous.find(item=>item.getAttribute('aria-pressed')==='true')?.focus()
  })
  group.append(button)
}
