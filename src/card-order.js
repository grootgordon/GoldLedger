// The display order is a permutation of stock IDs, including temporarily inactive
// cards. Never sort the name, profile or opening balance arrays themselves.
function stockSlots(dir){
  return dir.names.flatMap((name,i)=>name&&(dir.profiles?.[i]?.stock??true)?[i]:[])
}
function syncCardOrder(dir){
  if(!dir.cardOrder)return
  const remaining=new Set(stockSlots(dir))
  dir.cardOrder=dir.cardOrder.filter(i=>remaining.delete(i)).concat([...remaining])
}
function defaultCardOrder(b){
  return stockSlots(directory).sort((i,j)=>Number(!!b[j])-Number(!!b[i])||i-j)
}
function orderedCards(b){
  return directory.cardOrder||defaultCardOrder(b)
}
// A drag in a filtered view leaves all hidden cards in their previous slots.
function reorderCards(order,visible,from,to){
  const moved=visible.slice(),slots=new Set(visible)
  moved.splice(to,0,moved.splice(from,1)[0])
  let index=0
  return order.map(i=>slots.has(i)?moved[index++]:i)
}
async function saveCardOrder(order){
  if(writing||switching)return
  const next=structuredClone(directory)
  if(order)next.cardOrder=order
  else delete next.cardOrder
  if(!await storeDirectory(next,order?'调整存料卡顺序':'恢复存料卡默认排序'))return
  if(dlg.open)dlg.close()
  render()
  toast(order?'已保存存料卡顺序':'已恢复默认排序')
}
function sortCards(){
  const b=balances(date)
  let draft=orderedCards(b).slice(),manual=!!directory.cardOrder
  pop('存料卡排序','<p class="note">拖动左侧手柄，或点「置顶」。保存后，结存变化不会改变顺序。这里显示全部启用的卡。</p>'+
    '<div class="bar order-tools"><span id="orderMode"></span>'+btn('恢复默认','','compact')+'</div>'+
    '<div id="orderRows"></div><div class="error" id="err" role="alert"></div>',
    btn('取消','dlg.close()')+btn('保存顺序','','primary grow'))
  const rows=$('orderRows'),save=dlg.querySelector('.foot .primary')
  function draw(){
    const ids=draft.filter(activeVendor)
    $('orderMode').textContent=manual?'自定义顺序':'默认 · 有存料或欠料优先'
    save.disabled=manual===!!directory.cardOrder&&(!manual||draft.every((i,k)=>i===directory.cardOrder[k]))
    rows.innerHTML=ids.map((i,k)=>'<div class="order-row" data-card="'+i+'">'+
      '<span class="order-grip" aria-hidden="true">☰</span><div class="grow"><strong>'+displayName(i)+'</strong><small>'+grams(b[i])+' 克</small></div>'+
      [['置顶',0],['↑',k-1],['↓',k+1]].map(([label,to],n)=>'<button type="button" data-to="'+to+'" aria-label="'+['置顶','上移','下移'][n]+displayName(i)+'"'+((to===k&&manual)||to<0||to>=ids.length?' disabled':'')+'>'+label+'</button>').join('')+'</div>').join('')
    function move(from,to){
      draft=reorderCards(draft,ids,from,to)
      manual=true
      draw()
      rows.children[to].scrollIntoView({block:'nearest'})
    }
    rows.onclick=e=>{
      const button=e.target.closest('button[data-to]')
      if(!button)return
      const from=ids.indexOf(Number(button.parentNode.dataset.card)),to=Number(button.dataset.to)
      const action=Array.from(button.parentNode.querySelectorAll('button')).indexOf(button)
      move(from,to)
      const controls=rows.children[to].querySelectorAll('button')
      const focus=controls[action].disabled?rows.children[to].querySelector('button:enabled'):controls[action]
      focus?.focus({preventScroll:true})
    }
    rows.onreorder=move
  }
  dlg.querySelector('.order-tools button').onclick=()=>{
    draft=defaultCardOrder(b)
    manual=false
    draw()
  }
  save.onclick=()=>saveCardOrder(manual?draft:null)
  draw()
  enableCardDrag(rows,true)
}
function enableCardDrag(container,handles=false){
  if(container.children.length<2)return
  let blockClick=false
  container.addEventListener('click',e=>{
    if(blockClick&&e.detail){e.preventDefault();e.stopPropagation()}
  },true)
  container.oncontextmenu=e=>e.preventDefault()
  function start(e){
    const touch=e.type==='touchstart'
    if(writing||switching||(!touch&&e.button!==0)||(touch&&e.touches.length!==1))return
    if(handles&&!e.target.closest('.order-grip'))return
    const card=e.target.closest('[data-card]')
    if(!card)return
    const first=touch?e.touches[0]:e,from=Array.from(container.children).indexOf(card)
    const controller=new AbortController(),options={signal:controller.signal,passive:false}
    let active=false,target=null,ghost=null,frame=0,x=first.clientX,y=first.clientY
    const scroll=handles?dlg:document.scrollingElement
    const hold=setTimeout(begin,handles?0:380)
    function begin(){
      if(!container.isConnected||dlg.open!==handles)return finish(false)
      active=blockClick=true
      const box=card.getBoundingClientRect()
      ghost=card.cloneNode(true)
      ghost.classList.add('order-ghost')
      ghost.removeAttribute('data-card')
      ghost.setAttribute('aria-hidden','true')
      ghost.inert=true
      Object.assign(ghost.style,{width:box.width+'px',left:box.left+'px',top:box.top+'px'})
      const layer=handles?dlg:document.body
      layer.append(ghost)
      card.classList.add('order-source')
      paint()
    }
    function hitTest(){
      const hit=document.elementFromPoint(x,y)?.closest('[data-card]')
      return hit&&hit.parentElement===container&&hit!==card?hit:null
    }
    function paint(){
      if(!card.isConnected||dlg.open!==handles)return finish(false)
      ghost.style.transform='translate('+(x-first.clientX)+'px,'+(y-first.clientY)+'px)'
      const next=hitTest()
      if(next!==target){
        target?.classList.remove('order-target')
        target=next
        target?.classList.add('order-target')
      }
      const margin=handles?100:52
      const speed=y<margin?-9:y>window.innerHeight-margin?9:0
      if(speed&&Math.hypot(x-first.clientX,y-first.clientY)>8)scroll.scrollTop+=speed
      frame=requestAnimationFrame(paint)
    }
    function move(event){
      if(touch&&event.touches.length!==1)return finish(false)
      const p=touch?event.touches[0]:event
      x=p.clientX;y=p.clientY
      if(!active&&Math.hypot(x-first.clientX,y-first.clientY)>8){
        if(touch&&!handles)return finish(false)
        clearTimeout(hold);begin()
      }
      if(active&&event.cancelable)event.preventDefault()
    }
    function finish(drop){
      clearTimeout(hold)
      controller.abort()
      if(!active)return
      cancelAnimationFrame(frame)
      ghost.remove()
      card.classList.remove('order-source')
      target?.classList.remove('order-target')
      setTimeout(()=>{blockClick=false},300)
      if(!drop||!container.isConnected||dlg.open!==handles)return
      const to=Array.from(container.children).indexOf(hitTest())
      if(to>=0)container.onreorder(from,to)
    }
    document.addEventListener(touch?'touchmove':'mousemove',move,options)
    document.addEventListener(touch?'touchend':'mouseup',event=>{
      if(active&&event.cancelable)event.preventDefault()
      const p=touch?event.changedTouches[0]:event
      x=p.clientX;y=p.clientY
      finish(true)
    },options)
    document.addEventListener('touchstart',event=>{if(event.touches.length>1)finish(false)},options)
    document.addEventListener('touchcancel',()=>finish(false),options)
    document.addEventListener('keydown',event=>{if(event.key==='Escape')finish(false)},options)
    window.addEventListener('blur',()=>finish(false),options)
  }
  container.addEventListener('touchstart',start,{passive:true})
  container.addEventListener('mousedown',start)
}
