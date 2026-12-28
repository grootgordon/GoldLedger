const $=s=>document.getElementById(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const shapes={house:'M3 21V5l9-3v19m0-12h8v12M1 21h22M7 7v1m0 4v1m0 4v1m9-5v1m0 3v1',shop:'M4 11v10h16V11M2 8l2-5h16l2 5v1a3.33 3.33 0 0 1-6.67 0 3.33 3.33 0 1 1-6.66 0A3.33 3.33 0 0 1 2 9ZM9 21v-6h6v6',search:'M17 17l5 5M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0',file:'M5 2h10l4 4v16H5zM9 10h6m-6 4h6m-6 4h3',pic:'M3 3h18v18H3zM3 17l6-6 5 5 3-3 4 4M16 8h.1',close:'M6 6l12 12M18 6 6 18',next:'M9 5l7 7-7 7',up:'M12 16V3M6 9l6-6 6 6M3 15v6h18v-6'}
function icon(n){return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+shapes[n]+'"/></svg>'}
// Persisted numeric account IDs are append-only. The legacy four IDs never move.
const originalNames=['示例供应商甲','示例供应商乙','示例供应商丙','示例供应商丁']
let demoDirectory={profiles:originalNames.map(()=>({type:'公司',stock:true})),legacyBuyers:[],archived:[],names:originalNames.slice(),labels:['示例标签一','示例标签二','示例标签三','示例标签四','示例标签五'],links:[[0,1],[1],[0,2],[0,1,2]],log:[]}
let directory=demoDirectory,acc=directory.names,selection=[],nameQuery='',masked=false,homeScroll=0
const displayName=i=>esc(acc[i])
const buyerOf=r=>r.buyer??directory.legacyBuyers?.[r.customer]
const tradeParty=r=>r.t===0?r.a:r.t===5?buyerOf(r):null
const kinds=['采购','转存','存入','取出','兑换','销售','自用'],codes=['CG','ZC','CR','QC','XF','XS','ZY']
const demo=[],zero=()=>acc.map(()=>0)
const serverOnly=!!GoldNative.serverOnly
// Only confirmed server objects are JSON. Local drafts can contain Blob values.
function copyStored(value){
  if(serverOnly&&typeof structuredClone!=='function')return JSON.parse(JSON.stringify(value))
  return structuredClone(value)
}
let demoEnabled=false;if(!serverOnly)try{demoEnabled=localStorage.getItem('gold-demo-visible')==='1'}catch{}
// local distinguishes writable ledgers from the disposable demo.
let online=null
const activeStore=async()=>serverOnly?online:GoldNative.open()
let local=false,opening=zero(),revision=0,db,writing=false,switching=false
let remindEvidence=false
if(!serverOnly)try{remindEvidence=localStorage.getItem('evidence-reminders')==='1'}catch{}
function toggleReminders(enabled){
  remindEvidence=enabled
  if(!serverOnly)try{localStorage.setItem('evidence-reminders',enabled?'1':'0')}catch{}
  render()
}
let operatorName='老板'
let data=demo,account=-1,filter='全部',date='2026-12-24',timer,staged=[],busy=false
const g=v=>((v||0)/1000).toLocaleString('en-US',{minimumFractionDigits:3,maximumFractionDigits:3}),money=v=>v==null?'未填':'¥'+(v/100).toLocaleString('en-US',{minimumFractionDigits:2}),now=()=>new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,16)
function buildRow(t,d,a,b,w,note='',price=null,total=null){return {i:data.length,id:codes[t]+d.slice(2).replace(/-/g,'')+'-'+String(data.length+1).padStart(3,'0'),t,d,a,b,w,note,price,total,pays:[],files:[],logs:[]}};function add(...args){let r=buildRow(...args);data.push(r);return r}
const cash={from:'示例公司 · 示例银行  尾号 0001',to:'示例供应商甲 · 示例银行  尾号 0002',by:'示例经办人',time:'2026-12-20 10:16',amount:10000,files:[]}
add(0,'2026-12-20',0,0,100000,'示例采购，供应商确认存入。',1,10000).pays.push(cash)
add(1,'2026-12-20',0,acc.indexOf('示例供应商丙'),30000,'示例转存，尚未换货。')
add(1,'2026-12-21',0,acc.indexOf('示例供应商丁'),20000,'已转存示例供应商丁。')
add(4,'2026-12-24',acc.indexOf('示例供应商丙'),acc.indexOf('示例供应商丙'),12000,'换首饰')
data.forEach((r,i)=>{let time=r.d+' '+['10:20','15:08','11:30','14:23'][i];r.logs.push(['老板',time,'登记'+kinds[r.t]+' '+g(r.w)+' 克']);if(i===1||i===3){r.files.push({type:i===3?'扣料单':'微信确认',src:i===3?'单据照片':'微信',who:'采购',time});r.logs.unshift(['采购',time,'上传'+r.files[0].type])}})
function diff(r,i){if(r.voided)return 0;return r.t===1?(r.b===i?r.w:r.a===i?-r.w:0):r.b===i?(r.t>=3?-r.w:r.w):0}
const paidAmount=r=>r.pays.reduce((n,p)=>n+p.amount,0)
const needsPayment=r=>!r.pays.length||r.total!=null&&paidAmount(r)<r.total
function missing(r){
  if(r.voided)return ''
  if(r.t===0){
    const items=r.pays.flatMap((p,i)=>p.files.length?[]:['第 '+(i+1)+' 笔缺付款截图'])
    if(needsPayment(r))items.unshift(r.pays.length?'打款记录未达单据总额':'待补打款资料')
    return items.join('、')
  }
  if(r.t===5&&r.pays.some(p=>!p.files.length))return '待补收款凭证'
  return r.t===1&&!r.files.length?'待补转存凭证':''
}
function totalFiles(r){return r.files.length+r.pays.reduce((n,p)=>n+p.files.length,0)}
function mark(r){if(r.voided)return '<span class="tag">已作废</span>';let n=totalFiles(r);return remindEvidence&&missing(r)?'<span class="pill pending">待补凭证</span>':n?'<span class="pill">'+icon('pic')+n+' 张凭证</span>':'<span class="tag">暂无附件</span>'}
const dlg=$('pop'),kv=(k,v)=>'<div class="kv"><span>'+esc(k)+'</span><span>'+esc(v)+'</span></div>',btn=(txt,act,cls='compact')=>'<button type="button" class="'+cls+'" onclick="'+act+'">'+txt+'</button>'
function toast(t){clearTimeout(timer);$('toast').textContent=t;timer=setTimeout(()=>$('toast').textContent='',2600)}
function pop(title,inside,foot=''){if(writing)return;dlg.classList.remove('booking-screen','receipt-screen','pad-open');dlg.innerHTML='<div class="bar dhead"><h2>'+title+'</h2><button aria-label="关闭" onclick="dlg.close()" class="plain">'+icon('close')+'</button></div><div class="inside">'+inside+'</div>'+(foot?'<div class="foot bar">'+foot+'</div>':'');mountDateFields(dlg);if(!dlg.open)dlg.showModal();dlg.scrollTop=0;loadImages()}
function fileList(r,j){let files=j<0?r.files:r.pays[j].files
return files.map((f,k)=>'<button class="file" onclick="preview('+[r.i,j,k]+')">'+(f.asset?'<img alt="凭证缩略图" data-pic="'+[r.i,j,k]+'">':f.url?'<img alt="凭证缩略图" src="'+f.url+'">':'<span class="thumb mid">'+icon(j<0?'pic':'file')+'</span>')+'<span class="grow">'+esc(f.type)+(f.url||f.asset?'':' · 示例')+'<small>'+esc(f.src)+' · '+esc(f.who)+' · '+esc(f.time)+'</small></span>'+icon('next')+'</button>').join('')}
function detail(i,msg=''){
if(masked){pop('已隐藏数字','查看单据会显示克重和金额。',btn('取消','dlg.close()')+btn('显示并查看','masked=false;render();detail('+i+')','primary'));return}
let r=data[i],miss=remindEvidence&&missing(r),pay=paidAmount(r)
let inside=(msg?'<div class="notice" style="margin:0 0 12px">'+esc(msg)+'</div>':'')+'<div class="summary"><div class="bar"><small>'+r.d+' · '+r.id+'</small>'+mark(r)+'</div><h2>'+subject(r)+'</h2><b>'+g(r.w)+'</b> 克<div class="sub">'+(r.t===1?'转出、转入共用此单，净结存不变':r.t===0?'存入 '+displayName(r.b):r.t>=3?'从本账户扣减':'本账户增加')+'</div></div>'+(miss?'<div class="notice">'+miss+'，可在本单补充。</div>':'')
if(r.t===0){
  inside+='<div class="block">'+(r.material?kv('料型',r.material):'')+kv('采购单价',r.price==null?'未填':r.price.toFixed(4)+' 元/克')+kv('单据总金额',money(r.total))
  inside+=kv('已记录打款',r.pays.length?money(pay):'未登记')
  if(!r.voided&&r.total!=null)inside+=kv(pay>r.total?'多付':'待付',money(Math.abs(pay-r.total)))
  inside+='</div><div class="block"><h3>打款记录 · '+r.pays.length+' 笔</h3>'
  r.pays.forEach((p,j)=>{
    const via=p.method?kv('付款方式',p.method):
      kv('我方打款账号','•••• '+p.from.slice(-4))+kv('对方收款账号','•••• '+p.to.slice(-4))+
      '<details><summary class="sub">查看账户明细</summary>'+kv('我方',p.from)+kv('对方',p.to)+'</details>'
    inside+='<div style="padding:8px 0"><div class="bar"><b>第 '+(j+1)+' 笔</b><b>'+money(p.amount)+'</b></div>'+
      via+kv('打款时间',p.time)+kv('经办人',p.by)+fileList(r,j)+
      (canAttach(r,j)?btn(p.files.length?'追加付款凭证':'补付款凭证','attach('+i+','+j+')',p.files.length?'compact':'primary compact'):'')+'</div>'
  })
  if(!r.voided)inside+=btn('＋ 添加打款记录','payment('+i+')','action')
  inside+='</div>'
}
if(r.t===0)inside+=btn('查看往来明细','partyDetail('+r.a+')','action')
if(r.t===5)inside+=receiptDetails(r)
inside+='<div class="block"><div class="bar"><h3>业务图片 · '+r.files.length+' 张</h3>'+(canAttach(r,-1)?btn('＋ 补业务图片','attach('+i+',-1)'):'')+'</div>'+fileList(r,-1)+
  (!r.files.length&&canAttach(r,-1)?'<p class="sub">'+(r.t===0?'可上传采购单或微信确认。':'可上传微信截图、单据或交接照片。')+'</p>':'')+'</div>'+
  (r.note?'<div class="block"><h3>备注</h3>'+esc(r.note)+'</div>':'')+
  '<div class="block"><h3>操作记录</h3>'+r.logs.map(([who,t,what])=>'<div class="line">'+esc(what)+'<div class="sub">'+esc(who)+' · '+esc(t)+'</div></div>').join('')+'</div>'
if(r.t===0&&r.a!==r.b)inside='<div class="notice">'+(r.direct?'直送采购':'分别指定卖方和入库卡')+' · 仅计入'+displayName(r.b)+'</div>'+inside
if(r.t===0&&!r.voided&&activeVendor(r.b))inside+='<div class="block">'+btn('从本卡转存','create(1,'+r.b+')','action')+'</div>'
if(r.t===1&&!r.voided&&activeVendor(r.a))inside+='<div class="block">'+btn('继续从'+displayName(r.a)+'转存','create(1,'+r.a+')','action')+'</div>'
if(r.voided)inside='<div class="notice">已作废，不计入余额。原因：'+esc(r.voided)+'</div>'+inside
const status=r.voided?'<small>已作废</small>':local?btn('作废此单','voidForm('+i+')','plain warn compact'):'<small>示例账本</small>'
pop(kinds[r.t]+'详情',inside,status+btn('返回账本','dlg.close()','primary'))
}
function preview(i,j,k){let r=data[i],p=r.pays[j],f=(p?p.files:r.files)[k],pic=''
if(f.asset)pic='<img class="preview" data-pic="'+[i,j,k]+'" alt="凭证图片">'+btn('放大 / 还原','zoom(this)')
else if(f.url)pic='<img class="preview" alt="凭证图片" src="'+f.url+'">'+btn('放大 / 还原','zoom(this)')
else if(p)pic='<div class="sample"><div class="paper"><h2>示例回单</h2>'+kv('金额',money(p.amount))+kv(r.t===5?'买方':'付款账户',p.from)+kv(r.t===5?'收款方式':'收款账户',p.to)+kv(r.t===5?'收款时间':'打款时间',p.time)+'<div class="notice">虚拟演示，不具有付款效力</div></div></div>'
else pic='<div class="sample"><b>'+displayName(r.b)+' · 对话示例</b><div class="chat mine">请核对 '+r.d+' 的'+kinds[r.t]+'，共 '+g(r.w)+' 克。</div><div class="chat">'+(r.t===1?'已收到'+displayName(r.a)+'转来的 '+g(r.w)+' 克，记在您名下。':r.t>=3?'已确认扣料 '+g(r.w)+' 克。':'已确认存入 '+g(r.w)+' 克。')+'</div><small>仅为示意，非真实聊天记录</small></div>'
pop(esc(f.type),pic+'<div class="block">'+kv('关联单号',r.id)+kv('来源',f.src)+kv('上传人',f.who)+kv('上传时间',f.time)+kv('说明',f.note||'—')+'</div>',btn('返回单据','detail('+i+')','primary grow'))}
function zoom(b){let img=b.previousElementSibling;img.style.maxHeight=img.style.maxHeight?'':'none';img.style.width=img.style.width?'':'180%';img.style.maxWidth='none'}
function attach(i,j){staged=[];let pay=j>=0,r=data[i];if(!canAttach(r,j))return
pop(pay?r.t===5?'补收款凭证':'补付款凭证':'补业务图片','<div class="summary">'+subject(r)+' · '+g(r.w)+' 克<div class="sub">'+r.id+(pay?' · 第 '+(j+1)+' 笔 '+money(r.pays[j].amount):'')+'</div></div><div class="block"><p>将微信聊天截图或单据照片存到相册，再从这里选择。</p><small>'+(online?'保存时上传至企业服务，建议先遮挡敏感资料。':local?'仅存本机，建议先遮挡敏感资料。':'仅选测试图，')+'JPG、PNG 或 WebP，每张 ≤ 10 MB，最多 9 张。</small><label class="upload">'+icon('up')+'选择相册或本地图片<input hidden style="display:none" id="pick" type="file" accept="image/jpeg,image/png,image/webp" multiple></label><div class="center">'+(local?'':btn(pay?'使用示例回单':'使用示例微信图','sampleImage()'))+'</div><div id="images"></div><div id="err" class="error" role="status"></div></div><div class="grid block"><label>图片类型<select id="typ">'+(pay?r.t===5?'<option>收款截图</option><option>收款凭证</option>':'<option>付款凭证</option><option>银行回单</option>':'<option>微信确认</option><option>转存单</option><option>称重单</option><option>其他业务单据</option>')+'</select></label><label>图片来源<select id="src"><option>微信</option><option>银行 App</option><option>单据照片</option><option>其他</option></select></label><label class="full">补充说明（选填）<textarea id="caption" rows="2" maxlength="120" placeholder="例如，对方在微信中确认收到旧料"></textarea></label></div>',btn('取消','detail('+i+')')+btn('保存凭证','saveFiles('+i+','+j+')','primary grow'))
$('pick').onchange=e=>{readFiles([...e.target.files]);e.target.value=''}}
function sampleImage(){if(!staged.some(x=>!x.url)&&staged.length<9){staged.push({});if($('typ').options.length===2)$('src').value='银行 App';paint()}else $('err').textContent='已选择示例或达到 9 张上限。'}
function paint(){$('images').innerHTML=staged.map((f,k)=>'<div class="file">'+(f.url?'<img src="'+f.url+'" alt="测试图">':icon('file'))+'<div class="grow">'+esc(f.name||'示例凭证')+'</div>'+btn('移除','staged.splice('+k+',1);paint()','plain compact')+'</div>').join('');$('err').textContent=''}
async function readFiles(files){if(busy||!files.length)return;busy=true;let cur=staged,fail=[];try{for(let f of files){if(cur.length>=9||!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size>10485760){fail.push(f.name);continue}let url=URL.createObjectURL(f),img=new Image;img.src=url;try{await img.decode();cur.push({url,name:f.name.slice(0,500),blob:f})}catch{URL.revokeObjectURL(url);fail.push(f.name)}}if(cur===staged&&$('images')){paint();if(fail.length)$('err').textContent='未添加，请检查文件或张数：'+fail.join('、')}}finally{busy=false}}
document.onpaste=e=>{if(dlg.open&&$('pick')&&e.clipboardData.files.length){e.preventDefault();readFiles([...e.clipboardData.files])}}
async function saveFiles(i,j){if(!canAttach(data[i],j))return;if(!staged.length||busy){$('err').textContent=busy?'请稍候，正在检查图片':'请先选择图片或使用示例。';return}
let r=copyRow(i),files=j<0?r.files:r.pays[j].files,t=now(),typ=$('typ').value
for(let f of staged)files.push({...f,type:typ,src:$('src').value,who:operatorName,time:t,note:$('caption').value})
r.logs.unshift([operatorName,t,(j<0?'业务图片':'第 '+(j+1)+(r.t===5?' 笔收款':' 笔打款'))+' · 添加'+typ+' '+staged.length+' 张']);if(!await commit(r))return;render();detail(i,'已添加 '+staged.length+' 张凭证，结存不变。')}
function field(k,title,type='text',extra='',wide=false){return '<label class="'+(wide?'full':'')+'">'+title+'<input id="'+k+'" type="'+type+'" '+extra+'></label>'}
function formOpen(title,s,save,back,txt){pop(title,'<form id="form" autocomplete="off" class="grid">'+s+'<div id="err" class="error full"></div></form>',btn('取消',back)+'<button class="primary grow" form="form">'+txt+'</button>');$('form').onsubmit=e=>{e.preventDefault();save()}}
const val=k=>$(k).value.trim(),num=k=>val(k)?Number(val(k)):null,opt=(arr,n)=>arr.map((a,i)=>'<option value="'+i+'" '+(n===i?'selected':'')+'>'+a+'</option>').join('')
function payment(i){
  const r=data[i]
  if(r?.t!==0||r.voided)return
  const remaining=r.total==null?0:r.total-paidAmount(r)
  const amount=remaining>0?' value="'+(remaining/100).toFixed(2)+'"':''
  formOpen('添加打款记录','<div class="summary full">'+subject(r)+' · '+r.id+
    '<p class="sub">只登记已付款项。现金和扫码付款无需填写银行账号。</p></div>'+
    '<label class="full">付款方式<select id="payMethod"><option>银行转账</option><option>现金</option><option>微信</option><option>支付宝</option><option>其他</option></select></label>'+
    field('from','我方打款户名、银行及尾号','text','required maxlength=70 minlength=5 placeholder="示例公司 · 示例行 尾号 0001"',true)+
    field('to','实际收款户名、银行及尾号','text','required maxlength=70 minlength=5 placeholder="示例金行 · 示例行 尾号 0002"',true)+
    field('time','打款时间','datetime-local','required max="'+currentDay()+'T23:59" value="'+(local?now().replace(' ','T'):currentDay()+'T10:30')+'"',true)+
    field('amt','打款金额（元）','number','required inputmode="decimal" min=".01" max="999999999" step=".01"'+amount,true)+
    (amount?'<p class="sub full">已填入单据剩余金额，分次打款请改成这次实付的金额。</p>':'')+
    field('who','实际经办人','text','required maxlength=20 value="'+esc(operatorName)+'"',true),async()=>{
      if(data[i]!==r||r.voided)return
      const method=val('payMethod'),bank=method==='银行转账'
      if(!val('who')||bank&&(val('from').length<5||val('to').length<5))return fail('请补全双方账号和经办人。')
      const next=copyRow(i)
      const accounts=bank?{from:val('from'),to:val('to')}:{method,from:method,to:acc[r.a]}
      next.pays.push({...accounts,by:val('who'),time:val('time').replace('T',' '),amount:Math.round(num('amt')*100),files:[]})
      next.logs.unshift([operatorName,now(),'登记第 '+next.pays.length+' 笔打款 · '+method])
      if(await commit(next)){render();detail(i,'打款已记录，可继续补付款凭证。')}
    },'detail('+i+')','保存打款记录')
  $('payMethod').oninput=()=>{
    for(const id of ['from','to'])$(id).closest('label').hidden=$(id).disabled=val('payMethod')!=='银行转账'
  }
}
