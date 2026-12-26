// Quotes are reference values only. Never change purchase prices or booked weights.
let serviceConfig={}, deviceQuote=null
if(!serverOnly)try{deviceQuote=JSON.parse(localStorage.getItem('reference-price'))}catch{}
const usableQuote=q=>q&&Number.isSafeInteger(q.cents)&&q.cents>0&&q.cents<=99999999&&/^\d{4}-\d{2}-\d{2}$/.test(q.day)
function quoteForDay(){
  if(!local||date!==today())return null
  return [deviceQuote,serviceConfig.quote].filter(q=>usableQuote(q)&&q.day<=date).sort((a,b)=>b.day.localeCompare(a.day))[0]
}
function valuation(mg){
  if(!local||date!==today())return ''
  const q=masked?null:quoteForDay()
  let title='设置参考金价'
  if(masked)title='参考金价 · ••••'
  if(q){
    const cents=(BigInt(mg)*BigInt(q.cents)+500n)/1000n
    const value=masked?'••••':'¥'+(cents/100n).toLocaleString('en-US')+'.'+String(cents%100n).padStart(2,'0')
    title=(q.day===date?'今日':q.day+' 旧价')+' '+(q.cents/100).toFixed(2)+' 元/克'+(mg>0?' · 存料约 '+value:'')
  }
  return '<button class="valuation" onclick="quoteForm()">'+title+icon('next')+'</button>'
}
function quoteForm(){
  const q=quoteForDay()
  formOpen('参考金价','<div class="summary full">仅按各家正结存估算存料价值，不抵扣欠料，不折算纯度、损耗和工费。请按已确认的结算克重记料。</div>'+
    (q?'<p class="note full">当前采用'+(q===deviceQuote?serverOnly?'本次登录填报':'本机填报':'服务端发布')+'的 '+esc(q.day)+' 参考价。同日以本机为准。</p>':'')+
    field('rate','今日参考价（元/克）','number','required inputmode="decimal" min="0.01" max="999999.99" step="0.01" placeholder="填写今天的参考价"',true)+
    (deviceQuote?btn(serverOnly?'清除临时报价':'清除本机报价','saveQuote(null)','full plain'):''),
    ()=>saveQuote({cents:Math.round(num('rate')*100),day:today()}),'dlg.close()',serverOnly?'仅本次登录使用':'保存参考价')
}
function saveQuote(q){
  if(!serverOnly)try{localStorage.setItem('reference-price',JSON.stringify(q))}catch{return fail('未保存，请检查本机存储权限。')}
  deviceQuote=q;dlg.close();render()
}
async function fetchSettings(){
  if(serverOnly||!GoldNative.service)return
  try{
    const client=GoldNative.service
    const config=await client.config()
    if(client!==GoldNative.service)return
    serviceConfig=config
    if(local&&!online)backupNotice()
    $('announcement').textContent=String(config.notice||'').slice(0,160)
    // Updating this line must not reset a draft, a search or a date picker.
    const el=document.querySelector('.valuation')
    if(el&&local){
      const b=balances(date)
      el.outerHTML=valuation(account<0?b.reduce((s,x)=>s+Math.max(0,x),0):b[account])
    }
  }catch{/* Public settings are optional, even on a cold start. */}
}
function purchaseInfo(r){
  if((r.t!==0&&r.t!==5)||masked)return ''
  const text=[r.material,r.price!=null?r.price+' 元/克':'',r.total!=null?money(r.total):''].filter(Boolean)
  if(r.t===5&&!r.voided){
    const due=r.total-collected(r,date)
    text.push(due?'待收 '+money(due):'已收清')
  }
  if(r.t===0&&!r.voided&&r.total!=null){
    const due=r.total-collected(r,date)
    text.push(due>0?'待付 '+money(due):due<0?'多付 '+money(-due):'已付清')
  }
  return text.length?'<small class="purchase-data">'+esc(text.join(' · '))+'</small>':''
}
