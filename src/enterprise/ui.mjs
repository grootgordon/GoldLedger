// No document text or server response is evaluated as HTML.
export function h(tag,props,...children){
  const node=document.createElement(tag)
  for(const [key,value] of Object.entries(props||{})){
    if(value==null)continue
    if(key.startsWith('on')&&typeof value==='function')node.addEventListener(key.slice(2),value)
    else if(key==='class')node.className=value
    else if(['id','type','name','value','checked','hidden','disabled','multiple','maxLength','readOnly','required','open','inert'].includes(key))node[key]=value
    else node.setAttribute(key,String(value))
  }
  for(const part of children.flat(Infinity))if(part!==null&&part!==undefined&&part!==false)node.append(part)
  return node
}
export const text=(value,cls='')=>h('p',{class:cls},value)
export const note=value=>text(value,'hint')
export const title=(value,cls='')=>h('h2',{class:cls},value)
export const box=(...items)=>h('section',{class:'panel'},items)
export const group=(...items)=>h('div',{class:'group'},items)
export const pairs=(...items)=>h('div',{class:'pairs'},items)
export const actions=(...items)=>h('div',{class:'actions'},items)
export const button=(value,onclick,cls='',attrs={})=>h('button',{type:'button',class:cls,onclick,...attrs},value)
export const primary=(value,onclick)=>button(value,onclick,'primary')
export const submit=(value)=>h('button',{type:'submit',class:'primary'},value)
export const submitForm=(fn,...items)=>h('form',{autocomplete:'off',novalidate:true,onsubmit:e=>{e.preventDefault();fn()}},items)
export const input=(name,props={})=>h('input',{type:'text',name,autocomplete:'off',spellcheck:'false',...props})
export const field=(label,control,help,extra)=>h('label',{class:'field'},
  h('span',{},label),control,help&&h('small',{},help),extra)
export const check=(label,control)=>h('label',{class:'check'},control,h('span',{},label))
export const checkInput=(name,value=false)=>input(name,{type:'checkbox',checked:value})
export const decimalInput=name=>input(name,{inputmode:'decimal',maxLength:32,placeholder:'请填写'})
export function options(select,items,value){
  select.replaceChildren(...items.map(([id,label])=>h('option',{value:id},label)))
  if(value!=null)select.value=String(value)
  if(select.selectedIndex<0)select.value=''
  return select
}
export const select=(name,items,value)=>options(h('select',{name}),items,value)
export const picked=selector=>selector.value===''?null:Number(selector.value)
export const detail=(...lines)=>h('dl',{class:'values'},lines.map(([label,value,cls])=>
  h('div',{},h('dt',{},label),h('dd',{class:cls||''},value))))
export const badge=(label,cls='')=>h('span',{class:'badge '+cls},label)
export const mark=()=>h('div',{class:'brand'},h('img',{src:'/touch.png',width:48,height:48,alt:''}),
  h('span',{},'黄金账户',h('small',{},'联网版')))
export const busyBar=message=>h('div',{class:'progress',role:'status'},h('progress',{'aria-label':message}),message)
export const dateField=(name,value,max)=>input(name,{type:'date',value,min:'2000-01-01',max})
export const buttonLink=(title,body,onclick,foot)=>button([
  h('strong',{},title),h('span',{},body),foot&&h('small',{},foot)
],onclick,'tile')
export const setStatus=(holder,value,cls='')=>{
  holder.className=cls
  holder.replaceChildren(...(Array.isArray(value)?value:[value]))
  holder.hidden=!value
}
export function focusInput(page,error){
  const input=error.input&&page.node.querySelector('[name="'+CSS.escape(error.input)+'"]')
  if(!input||!input.isConnected||input.disabled)return
  const previous=page.node.querySelector('[aria-describedby=field-problem]')
  previous?.removeAttribute('aria-invalid')
  previous?.removeAttribute('aria-describedby')
  page.node.querySelector('#field-problem')?.remove()
  const hint=h('span',{id:'field-problem',class:'negative'},sayError(error))
  input.insertAdjacentElement('afterend',hint)
  input.setAttribute('aria-invalid','true')
  input.setAttribute('aria-describedby','field-problem')
  input.addEventListener('input',()=>{
    input.removeAttribute('aria-invalid')
    input.removeAttribute('aria-describedby')
    hint.remove()
  },{once:true})
  input.focus({preventScroll:true})
  input.scrollIntoView({block:'center'})
}
export function sayError(error){
  if(error?.status===409){
    const n=error.remaining
    if(error.issue==='remaining'&&Number.isSafeInteger(n)&&n>=0)
      return n?'这张单还剩 '+Math.floor(n/100)+'.'+String(n%100).padStart(2,'0')+' 元未收，请核对本次收款。':'这张单已收齐，请勿重复收款。'
    const advice=new Map([
      ['party','这张存料卡或往来方已改名或停用，请返回核对。'],
      ['weight','要扣料的卡结存已变，请返回核对剩余克重。'],
      ['voided','这张单已作废或找不到了，请返回流水核对。'],
      ['changed','这张单上有新记录，请核对收付和凭证再继续。'],
      ['policy','记账方式已变，请返回原单重新核对。'],
      ['member','成员的记账权限已变，请联系管理账本的人。'],
      ['duplicate','这次操作已经处理，请查看处理记录。'],
      ['decided','这张单已处理，请查看处理记录。']
    ])
    if(advice.has(error.issue))return advice.get(error.issue)
  }
  if(error?.cancelled||error?.display)return error.message
  if(error?.status===409)return '账本有更新，请先核对最新原单和结存。'
  if(error?.status&&error.status<500)return error.message
  if(error?.name==='AbortError'||error?.name==='TimeoutError')return '等候时间较长，请检查网络后再试。'
  return '暂时无法完成，请检查连接后重试。'
}
export function confirmAction(title,summary,action,cancel='取消',danger=true){
  const dialog=document.getElementById('decision')
  if(dialog.open||!dialog.showModal)return Promise.resolve(false)
  return new Promise(resolve=>{
    const stay=button(cancel,()=>dialog.close('stay'))
    const accept=button(action,()=>dialog.close('accept'),danger?'danger':'primary')
    dialog.replaceChildren(h('h2',{id:'decision-title'},title),h('div',{id:'decision-summary'},summary),
      actions(stay,accept))
    dialog.returnValue=''
    dialog.addEventListener('close',()=>{
      const ok=dialog.returnValue==='accept'&&!document.hidden
      dialog.replaceChildren()
      dialog.returnValue=''
      resolve(ok)
    },{once:true})
    dialog.showModal()
    stay.focus()
  })
}
export function closeDecision(){
  const dialog=document.getElementById('decision')
  if(dialog.open)dialog.close('stay')
  dialog.replaceChildren()
}
export function installFile(bytes,type,name){
  const url=URL.createObjectURL(new Blob([bytes],{type}))
  const a=h('a',{href:url,download:name,rel:'noopener'})
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
