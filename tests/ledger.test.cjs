const {test}=require('node:test')
const assert=require('node:assert/strict')
const {DatabaseSync}=require('node:sqlite')
const {readFileSync,mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {BookStore}=require('../src/storage.mjs')
const names=['示例供应商甲','示例供应商乙','示例供应商丙','示例供应商丁']
const dir={names,links:[[0,1],[1],[0],[0,1]],labels:['常用','可买料'],log:[]}
const opening=[0,0,0,0]
const encode=async b=>'data:'+b.type+';base64,'+Buffer.from(await b.arrayBuffer()).toString('base64')
const fixture=()=>[
  {i:0,id:'CG261224-001',d:'2026-12-24',a:0,b:0,w:500000,t:0,price:800,total:40000000,note:"a' b 中文",files:[],pays:[{from:'0012',to:'0034',by:'测试',time:'2026-12-24 10:10',amount:40000000,files:[]}],logs:[]},
  {i:1,id:'ZC261224-002',d:'2026-12-24',a:0,b:3,w:300000,t:1,price:null,total:null,note:'',files:[],pays:[],logs:[]},
  {i:2,id:'XF261224-003',d:'2026-12-24',a:3,b:3,w:80000,t:4,price:null,total:null,note:'换首饰',files:[],pays:[],logs:[]}
]
const receipt=bytes=>({type:'付款截图',src:'微信',name:'test.png',who:'测试',note:'',time:'2026-12-24 10:11',blob:new Blob([bytes],{type:'image/png'})})
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
async function open(path=':memory:'){
 const conn=new DatabaseSync(path)
 const store=new BookStore({
   execute:sql=>conn.exec(sql),
   query:(sql,p=[])=>({values:conn.prepare(sql).all(...p)}),
   run:(sql,p,tx)=>{assert.equal(tx,false);conn.prepare(sql).run(...p)},
   beginTransaction:()=>conn.exec('BEGIN IMMEDIATE'),
   commitTransaction:()=>conn.exec('COMMIT'),
   rollbackTransaction:()=>conn.exec('ROLLBACK')
 })
 await store.init()
 return {conn,store}
}
// Exercise the actual classic scripts together without a WebView. Stub DOM and image decoder only.
function logic(store){
 const items={}
 const document={getElementById:id=>items[id]??={value:'',addEventListener(){},setAttribute(){},style:{}},querySelector:()=>({})}
 const src=['book14','views15','tags15','entry14','ledger14'].map(f=>readFileSync('src/'+f+'.js','utf8')).join('\n').split("$('lens').innerHTML=")[0]
 return Function('document','Image','GoldNative',src+`
  return {readBook, demo:()=>balances('2026-12-24'),
    apply(snap){data=snap.rows;directory=snap.directory;opening=snap.opening;acc=directory.names;return balances('2026-12-24')},
    filter(ids){return matched(ids,'')},
    diff, draft(){entry={source:2,type:0};$('seller').value='2';$('day').value='2026-12-24';$('prices').hidden=true;$('weight').value='57.850';$('note').value='';return draftRow()}}
 `)(document,class {async decode(){}},{open:async()=>store})
}
test('同卡采购、转存、兑换、组合筛选，关闭并重开 SQLite',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'goldledger-'))
 t.after(()=>rmSync(folder,{recursive:true,force:true}))
 const file=join(folder,'test.sqlite')
 const first=await open(file)
 assert.equal(await first.store.read(),null)
 const app=logic(first.store)
 assert.deepEqual(app.demo(),[50000,0,18000,20000])
 const purchase=app.draft()
 assert.deepEqual([purchase.a,purchase.b,purchase.w],[2,2,57850])
 await first.store.write(fixture(),opening,dir,0,encode);first.conn.close()
 const {store,conn}=await open(file)
 const snap=await store.read()
 assert.deepEqual(app.apply(snap),[200000,0,0,220000])
 assert.deepEqual(app.filter([0,1]),[0,3])
 assert.deepEqual(snap.rows,fixture())
 assert.equal(conn.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
 conn.close()
})
test('四家供应商间 12 个转存方向，转出与转入相抵',async()=>{
 const app=logic()
 for(let a=0;a<4;a++)for(let b=0;b<4;b++)if(a!==b){
   const row={a,b,t:1,w:57850}
   assert.equal(app.diff(row,a),-57850);assert.equal(app.diff(row,b),57850)
   assert.equal(names.reduce((n,_,i)=>n+app.diff(row,i),0),0)
 }
})
test('付款截图分块，追加凭证后作废，原始图片保留',async()=>{
 const {conn,store}=await open(),rows=fixture()
 const file=receipt(Buffer.alloc(823417,92)),bytes=await encode(file.blob)
 rows[0].pays[0].files.push(file)
 await store.write(rows,opening,dir,0,encode)
 assert.ok(file.parts>4);assert.equal(await store.getImage(file),bytes)
 rows[0].files.push(receipt(png));await store.write([rows[0]],opening,dir,1,encode)
 rows[0].voided='重记';await store.write([rows[0]],opening,dir,2,encode)
 const snap=await store.read()
 assert.equal(await store.getImage(snap.rows[0].pays[0].files[0]),bytes)
 assert.equal(conn.prepare('SELECT COUNT(*) AS n FROM evidence').get().n,file.parts+1)
 assert.deepEqual(logic(store).apply(snap),[-300000,0,0,220000])
 conn.close()
})
test('故障回滚无孤立图片，拒绝旧版本并发覆盖',async()=>{
 const {conn,store}=await open()
 await store.write([],opening,dir,0,encode)
 const rows=fixture();rows[0].files=[receipt(png)];rows[1].b=rows[1].a
 await assert.rejects(store.write(rows,opening,dir,1,encode),/CHECK/)
 assert.equal(conn.prepare('SELECT COUNT(*) AS n FROM evidence').get().n,0)
 assert.equal((await store.read()).rows.length,0)
 await assert.rejects(store.write(fixture(),opening,dir,0,encode),/conflict/)
 assert.equal((await store.read()).revision,1);conn.close()
})
test('关闭 SQLite 后快照跨库重开：两笔独立付款、作废转存与原图不丢',async t=>{
 const fs=require('node:fs'),crypto=require('node:crypto')
 const dirPath=mkdtempSync(join(tmpdir(),'gl-snapshot-'))
 t.after(()=>rmSync(dirPath,{recursive:true,force:true}))
 const original=join(dirPath,'active.db'),snapshot=join(dirPath,'ledger.sqlite')
 const {store,conn}=await open(original)
 const rows=fixture();const a=receipt(png),b=receipt(Buffer.concat([png,Buffer.alloc(900000,31)])),c=receipt(Buffer.concat([png,Buffer.from('third')]))
 const goldAssets=await Promise.all([a,b,c].map(f=>encode(f.blob)))
 rows[0].pays[0].files=[a]
 rows[0].pays.push({...rows[0].pays[0],to:'0099',files:[b]})
 rows[1].files=[c];rows[1].voided='更正'
 conn.exec('PRAGMA journal_mode=WAL')
 await store.write(rows,opening,dir,0,encode)
 conn.exec('PRAGMA wal_checkpoint(TRUNCATE)');conn.close()
 fs.copyFileSync(original,snapshot)
 const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
 assert.equal(hash(snapshot),hash(original))
 const other=await open(snapshot)
 const got=await other.store.read()
 assert.equal(got.rows[0].pays[0].to,'0034');assert.equal(got.rows[0].pays[1].to,'0099')
 assert.equal(got.rows[1].voided,'更正')
 for(const [i,f] of [got.rows[0].pays[0].files[0],got.rows[0].pays[1].files[0],got.rows[1].files[0]].entries())assert.equal(await other.store.getImage(f),goldAssets[i])
 assert.deepEqual(logic(other.store).apply(got),[500000,0,0,-80000])
 assert.equal(other.conn.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
 other.conn.close()
 const bad=join(dirPath,'truncated.db');fs.writeFileSync(bad,fs.readFileSync(original).subarray(0,128))
 assert.notEqual(hash(bad),hash(original))
 const originalAfter=await open(original)
 assert.equal((await originalAfter.store.read()).rows.length,3);originalAfter.conn.close()
})
async function pageFixture(t,seed=true,remote=null){
 const {JSDOM}=require('jsdom')
 const {conn,store}=await open()
 // Existing installations can have the four original placeholder suppliers.
 if(typeof seed==='object')await store.write(seed.rows,seed.opening,seed.directory,0,encode)
 else if(seed)await store.write([],opening,{names,labels:[],links:names.map(()=>[]),log:[]},0,encode)
 const dom=new JSDOM(readFileSync('src/index.html','utf8'),{runScripts:'outside-only',url:'https://localhost/'})
 const w=dom.window
 t.after(()=>{w.close();conn.close()})
 w.GoldNative={open:async()=>store,...remote,supplierKeys:name=>{const {pinyin}=require('pinyin-pro');const clean=s=>s.toLowerCase().replace(/\s/g,'');const full=clean(pinyin(name,{toneType:'none'}));return {full,initial:clean(pinyin(name,{pattern:'first',toneType:'none'})),group:full[0].toUpperCase()}}}
 w.structuredClone=structuredClone
 w.scrollTo=()=>{}
 w.HTMLElement.prototype.scrollIntoView=()=>{}
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
 w.HTMLDialogElement.prototype.close=function(){this.open=false}
 const get=id=>w.document.getElementById(id)
 const source=Array.from(w.document.scripts).map(s=>s.getAttribute('src')).filter(s=>s!=='native.js').map(n=>readFileSync('src/'+(remote&&n==='transfer.js'?'connection.js':n),'utf8')).join('\n')
 w.eval(source+`;window.api={...(GoldNative.serverOnly?{connectAccount,leaveOnline,refreshOnline,openHistory,browseHistory}:{importPortable,exportPortable}),exportJournal,sortCards,saveCardOrder,tradeSummary,stockReport,partyList,partyDetail,toggleParty,editParty,linkLegacyForm,unifyDirectory,receiptPayment,balances,saveQuote,today,mask(){masked=!masked;render()},quickVendor,saveQuickVendor,quickPick,toggleReminders,readBook,confirmCleanExamples,cleanExamples,removeVendor,confirmRemoveVendor,restoreVendor,archivedVendors,manage,voidForm,detail,attach,readFiles,saveFiles,startBalance,statement,fillAll,payment,restoreAmount,editLabels,addLabel,saveLabels,create,submitEntry,switchBook,showAccount,recalc,settings,toggleDemo,changeKind,openSupplier,drawSuppliers,chooseSupplier,sourceId,applyLarge(){directory.names.push(...Array.from({length:120},(_,i)=>'测试供应商'+i));directory.links.push(...Array.from({length:120},()=>[]));opening.push(...Array(120).fill(0));acc=directory.names;}}`)
 await new Promise(r=>setImmediate(r))
 if(!remote)assert.match(get('notice').textContent,/离线账本/)
 const input=(id,value)=>{
   get(id).value=value
   get(id).dispatchEvent(new w.Event('input',{bubbles:true}))
 }
 const choose=(field,i)=>{w.api.openSupplier(field);w.api.chooseSupplier(i)}
 return {w,get,store,input,choose}
}
test('采购按分取整，手填不覆盖，可恢复自动计算，付款默认填剩余金额',async t=>{
 const {w,get,store,input,choose}=await pageFixture(t)
 w.api.create(0,-1,true)
 assert.equal(get('kind'),null)
 input('weight','1')
 input('price','1.005')
 assert.equal(get('amount').value,'1.01')
 input('price','')
 assert.equal(get('amount').value,'')
 input('price','800.1234')
 input('weight','57.850')
 assert.equal(get('amount').value,'46287.14')
 choose('source',0)
 input('amount','46288.00')
 input('price','800')
 assert.equal(get('amount').value,'46288.00')
 assert.match(get('estimate').textContent,/46,280.00/)
 w.api.restoreAmount()
 assert.equal(get('amount').value,'46280.00')
 await w.api.submitEntry()
 assert.equal((await store.read()).rows[0].total,4628000)
 assert.match(get('pop').textContent,/采购已记好/)
 w.api.payment(0)
 assert.equal(get('amt').value,'46280.00')
 input('from','A银行00001');input('to','B银行00002');input('who','经办')
 input('amt','20000.50')
 get('form').requestSubmit()
 await new Promise(r=>setImmediate(r))
 w.api.payment(0)
 assert.equal(get('amt').value,'26279.50')
 w.api.create(7,1)
 choose('target',0)
 input('weight','2.000');input('price','500')
 assert.equal(get('amount').value,'1000.00')
 input('amount','999.98')
 get('checks').querySelector('input').checked=true
 await w.api.submitEntry()
 const direct=(await store.read()).rows[1]
 assert.deepEqual([direct.direct,direct.a,direct.b,direct.total],[true,0,1,99998])
})
test('可先选转入方，排除同家，全部转出后更换转出方会清空克重',async t=>{
 const {w,get,store,input,choose}=await pageFixture(t)
 w.api.create(0,0)
 input('weight','100');input('price','800')
 await w.api.submitEntry()
 assert.match(get('pop').textContent,/转存这笔黄金/)
 w.api.create(1,-1,true)
 choose('target',1)
 w.api.openSupplier('source')
 assert.doesNotMatch(get('pickList').textContent,/示例供应商乙/)
 w.api.chooseSupplier(0)
 w.api.fillAll()
 assert.equal(get('weight').value,'100.000')
 choose('target',2)
 assert.equal(get('weight').value,'100.000')
 choose('source',3)
 assert.equal(get('weight').value,'')
 assert.equal(get('target').value,'2')
 choose('source',0)
 input('weight','30')
 assert.match(get('effect').textContent,/转出.*70.000.*转入.*30.000/)
 await w.api.submitEntry()
 const snap=await store.read()
 assert.equal(snap.rows.length,2)
 assert.deepEqual([snap.rows[1].a,snap.rows[1].b,snap.rows[1].w,snap.rows[1].total],[0,2,30000,null])
 assert.match(get('pop').textContent,/两家都已更新/)
 assert.deepEqual(logic(store).apply({...snap,rows:snap.rows.map(r=>({...r,d:'2026-12-24'}))}),[70000,0,30000,0])
})
test('超范围不可自动入账，切换类型不会残留金额，欠料仍需核对',async t=>{
 const {w,get,input,choose}=await pageFixture(t)
 w.api.create()
 choose('source',0)
 input('weight','99999999');input('price','999999')
 assert.equal(get('form').checkValidity(),false)
 assert.equal(get('amount').value,'')
 input('weight','1');input('amount','123')
 w.api.changeKind(1)
 choose('source',0);choose('target',1);input('weight','50')
 assert.equal(get('form').checkValidity(),false)
 get('checks').querySelector('input').checked=true
 assert.equal(get('form').checkValidity(),true)
 w.api.changeKind(0)
 assert.equal(get('amount').value,'')
 assert.equal(get('price').value,'')
 input('weight','57.85')
 input('price','805.62')
 assert.equal(get('amount').value,'46605.12')
})
test('触屏数字键盘可退格、改小数、清空，返回先收键盘再保护草稿',async t=>{
 const {w,get,store}=await pageFixture(t)
 w.matchMedia=()=>({matches:true})
 w.requestAnimationFrame=fn=>fn()
 w.api.create(0,0)
 const tap=keys=>{for(const key of keys)get('decimalPad').querySelector('[data-key="'+key+'"]').click()}
 get('weight').focus()
 assert.equal(get('decimalPad').hidden,false)
 tap('57.8.59⌫')
 assert.equal(get('weight').value,'57.85')
 get('price').focus()
 tap('805.62')
 assert.equal(get('amount').value,'46605.12')
 get('amount').focus()
 get('numbers').querySelector('[aria-label="清空总金额"]').click()
 tap('123.456')
 assert.equal(get('form').checkValidity(),false)
 tap('⌫')
 assert.equal(get('amount').value,'123.45')
 assert.equal(w.handleLedgerBack(),true)
 assert.equal(get('decimalPad').hidden,true)
 assert.equal(get('discardEntry').open,false)
 w.handleLedgerBack()
 assert.equal(get('discardEntry').open,true)
 w.handleLedgerBack()
 assert.equal(get('discardEntry').open,false)
 assert.equal(get('amount').value,'123.45')
 await w.api.submitEntry()
 assert.equal((await store.read()).rows[0].total,12345)
})
test('从采购带入的克重与账户全部余额分开，转出方可换且不能与转入方相同',async t=>{
 const {w,get,input,choose,store}=await pageFixture(t)
 w.api.create(0,0)
 input('weight','100')
 await w.api.submitEntry()
 w.api.create(1,0,true,25000)
 assert.equal(get('weight').value,'25.000')
 assert.equal(w.api.sourceId(),0)
 choose('target',1)
 w.api.fillAll()
 assert.equal(get('weight').value,'100.000')
 choose('source',1)
 assert.equal(w.api.sourceId(),0)
 choose('source',2)
 assert.equal(get('weight').value,'')
 assert.equal(w.api.sourceId(),2)
 for(const value of ['-1','2e2','0.0005','abc','999999999']){
   input('weight',value)
   assert.equal(get('weight').validity.valid,false)
 }
 assert.equal((await store.read()).rows.length,1)
})
test('页面脚本联调：默认本机 → 新增供应商和标签 → 采购 → 切换示例 → 恢复本机',async t=>{
 const {w,get,store}=await pageFixture(t)
 w.api.editLabels(-1)
 get('vendor').value='联调测试'
 get('tagText').value='常用'
 w.api.addLabel()
 await w.api.saveLabels()
 assert.match(get('cardGroup').textContent,/联调测试/)
 w.api.showAccount(4)
 w.api.create(0)
 get('weight').value='57.850'
 w.api.recalc()
 await w.api.submitEntry()
 assert.match(get('top').textContent,/57.850/)
 const snap=await store.read()
 assert.equal(snap.rows[0].b,4)
 assert.equal(snap.rows[0].w,57850)
 assert.equal(snap.directory.labels[0],'常用')
 get('pop').close()
 w.api.settings();assert.equal(get('demoSetting').checked,false);await w.api.toggleDemo(true);get('pop').close();await w.api.switchBook(false)
 assert.match(get('top').textContent,/88.000/)
 await w.api.switchBook(true)
 assert.match(get('top').textContent,/57.850/)
 assert.doesNotMatch(get('top').textContent,/88.000/)
 w.api.settings();await w.api.toggleDemo(false);get('pop').close();assert.equal(get('bookToggle').hidden,true)
 w.api.showAccount(-1);w.api.applyLarge();w.api.create(0);assert.equal(w.document.querySelectorAll('.kind-choice').length,7)
 w.api.changeKind(1);w.api.openSupplier('source');get('pickSearch').value='yingshangyi';w.api.drawSuppliers()
 assert.match(get('pickList').textContent,/示例供应商乙/);assert.doesNotMatch(get('pickList').textContent,/测试供应商/)
 w.api.chooseSupplier(1);assert.equal(w.api.sourceId(),1);w.api.openSupplier('target');get('pickSearch').value='slgysy';w.api.drawSuppliers()
 assert.doesNotMatch(get('pickList').textContent,/示例供应商乙/)
 get('pickSearch').value='测试供应商119';w.api.drawSuppliers();assert.match(get('pickList').textContent,/测试供应商119/)
})
test('真实恢复控制流：开启失败时调用旧账本回滚，成功返回验证数据',async()=>{
 const src=readFileSync('src/native.mjs','utf8')
 const fn=src.slice(src.indexOf('export async function restoreBackup('),src.length).replace('export async function','async function')
 const calls=[]
 const make=(validate)=>Function('Backup','closeForSnapshot','open','sqlite','database','connection',fn+';return restoreBackup')({activate:async()=>calls.push('activate'),rollback:async()=>calls.push('rollback')},async()=>calls.push('close'),async()=>calls.push('open'),{isConnection:async()=>({result:true}),closeConnection:async()=>calls.push('close')},'test',null)(validate)
 assert.deepEqual(await make(async()=>({ok:true})),{ok:true});assert.deepEqual(calls,['close','activate','open'])
 calls.length=0;await assert.rejects(make(async()=>{throw Error('bad data')}),/bad data/);assert.deepEqual(calls,['close','activate','open','close','rollback','open'])
})
test('Android 原生日期选择：取消不改表单，改日期重算结存，同日不清空全部转出',async t=>{
 const {w,get,input,choose}=await pageFixture(t)
 const calls=[]
 let reply={cancelled:true}
 w.GoldNative.pickDate=async options=>{calls.push(options);return reply}
 w.api.create(0,0)
 const day=get('day').value
 input('weight','100')
 input('price','800')
 const pick=()=>get('form').querySelector('.date-choice').onclick()
 await pick()
 assert.equal(calls[0].min,'2000-01-01')
 assert.equal(calls[0].max,day)
 assert.equal(calls[0].value,day)
 assert.equal(get('day').value,day)
 assert.equal(get('amount').value,'80000.00')
 reply={value:'2099-01-01'}
 await pick()
 assert.equal(get('day').value,day)
 await w.api.submitEntry()
 w.api.create(1,0)
 choose('target',1)
 w.api.fillAll()
 reply={value:day}
 await pick()
 assert.equal(get('weight').value,'100.000')
 reply={value:'2020-02-29'}
 await pick()
 assert.equal(get('day').value,'2020-02-29')
 assert.equal(get('weight').value,'')
 assert.equal(get('useAll').hidden,true)
 assert.match(get('sourceBtn').textContent,/结存 0.000/)
 assert.match(get('form').querySelector('.date-choice').textContent,/2020.02.29/)
})
test('原生打款日期与时间独立修改，取消不变，旧响应不会串入新表单',async t=>{
 const {w,get,input}=await pageFixture(t)
 w.api.create(0,0)
 input('weight','1')
 await w.api.submitEntry()
 const calls=[]
 let reply={value:'09:08'}
 w.GoldNative.pickDate=async options=>{calls.push(options);return reply}
 w.api.payment(0)
 const [day,clock]=get('form').querySelectorAll('.date-choice')
 const initial=get('time').value.slice(0,10),startTime=get('time').value.slice(11)
 await clock.onclick()
 assert.equal(calls[0].kind,'time')
 assert.equal(calls[0].value,startTime)
 assert.equal(calls[0].max,w.api.today())
 assert.equal(get('time').value,initial+'T09:08')
 reply={cancelled:true}
 await day.onclick()
 assert.equal(get('time').value,initial+'T09:08')
 reply={value:'2024-02-29'}
 await day.onclick()
 assert.equal(get('time').value,'2024-02-29T09:08')
 let done
 w.GoldNative.pickDate=()=>new Promise(resolve=>{done=resolve})
 const pending=clock.onclick()
 w.api.payment(0)
 const fresh=get('time').value
 done({value:'11:20'})
 await pending
 assert.equal(get('time').value,fresh)
})
test('总览切换历史日期、对账起止日及原生选择失败回退',async t=>{
 const {w,get,input}=await pageFixture(t)
 w.GoldNative.pickDate=async()=>({value:'2020-01-01'})
 w.api.create(0,0)
 input('weight','100')
 await w.api.submitEntry()
 get('pop').close()
 await get('top').querySelector('.date-choice').onclick()
 assert.match(get('top').textContent,/2020.01.01/)
 assert.match(get('top').querySelector('.big').textContent,/^0.000/)
 w.api.showAccount(0)
 w.api.statement()
 const [lo,hi]=get('pop').querySelectorAll('.date-choice')
 w.GoldNative.pickDate=async()=>({value:'2019-12-31'})
 await hi.onclick()
 assert.match(get('results').textContent,/日期范围/)
 await lo.onclick()
 assert.match(get('results').textContent,/期末/)
 w.GoldNative.pickDate=async()=>{throw Error('unavailable')}
 await lo.onclick()
 assert.equal(get('since').closest('label').hidden,false)
 assert.equal(get('since').value,'2019-12-31')
})
test('新本机账本从空名单开始，示例账本可以改名和删除，两个账本互不影响',async t=>{
 const {w,get,store}=await pageFixture(t,false)
 assert.doesNotMatch(get('cardGroup').textContent,/示例供应商/)
 assert.equal((await w.api.readBook()).directory.names.length,0)
 w.api.editLabels(-1);get('vendor').value='新金行';await w.api.saveLabels()
 assert.deepEqual((await store.read()).directory.names,['新金行'])
 await w.api.toggleDemo(true);await w.api.switchBook(false)
 w.api.editLabels(0);get('vendor').value='演示甲改名';await w.api.saveLabels()
 assert.match(get('rows').textContent,/演示甲改名/)
 w.api.confirmRemoveVendor(1)
 assert.match(get('pop').textContent,/确认删除/)
 await w.api.removeVendor(1)
 assert.doesNotMatch(get('cardGroup').textContent,/示例供应商乙/)
 assert.match(get('top').textContent,/88.000/)
 await w.api.switchBook(true)
 assert.match(get('cardGroup').textContent,/新金行/)
 assert.deepEqual((await store.read()).directory.names,['新金行'])
})
test('删除不改变其他供应商编号，改名保留流水，停用不改变结存，恢复后可继续记账',async t=>{
 const {w,get,store,input}=await pageFixture(t)
 w.api.create(0,2);input('weight','25');await w.api.submitEntry()
 const before=(await store.read()).rows
 w.api.editLabels(2)
 get('vendor').value='   ';await w.api.saveLabels();assert.match(get('err').textContent,/存料卡名称/)
 get('vendor').value=names[0];await w.api.saveLabels();assert.match(get('err').textContent,/同名/)
 get('vendor').value='金行<丙>';await w.api.saveLabels()
 assert.match(get('rows').textContent,/金行<丙>/)
 w.api.confirmRemoveVendor(1);await w.api.removeVendor(1)
 w.api.editLabels(-1);get('vendor').value=names[1];await w.api.saveLabels()
 w.api.confirmRemoveVendor(2)
 assert.match(get('pop').textContent,/确认停用/)
 await w.api.removeVendor(2)
 const snap=await w.api.readBook()
 assert.equal(snap.directory.names[1],null)
 assert.equal(snap.directory.names[2],'金行<丙>')
 assert.equal(snap.directory.names[4],names[1])
 assert.deepEqual(snap.rows,before)
 assert.deepEqual([...snap.directory.archived],[2])
 assert.match(get('top').textContent,/25.000/)
 assert.doesNotMatch(get('cardGroup').textContent,/金行<丙>/)
 w.api.create(0,-1,true);w.api.openSupplier('source')
 assert.doesNotMatch(get('pickList').textContent,/金行<丙>/)
 w.api.chooseSupplier(2);assert.equal(w.api.sourceId(),null)
 get('supplierPicker').close();get('pop').close()
 await w.api.toggleDemo(true);await w.api.switchBook(false);await w.api.switchBook(true)
 w.api.archivedVendors();assert.match(get('pop').textContent,/金行<丙>/)
 await w.api.restoreVendor(2)
 assert.match(get('cardGroup').textContent,/金行<丙>/)
 w.api.create(0,-1,true);w.api.openSupplier('source')
 assert.match(get('pickList').textContent,/金行<丙>/)
 assert.deepEqual((await store.read()).rows,before)
})
test('批量清理仅包含没有改名、期初、标签或历史的旧版示例，已作废流水也保护',async t=>{
 const {w,get,input,store}=await pageFixture(t)
 w.api.startBalance();input('op0','1.234');get('form').requestSubmit()
 await new Promise(r=>setImmediate(r))
 w.api.editLabels(1);get('tagText').value='保留';await w.api.saveLabels()
 w.api.create(0,2);input('weight','5');await w.api.submitEntry()
 w.api.voidForm(0);input('why','重记');get('form').requestSubmit()
 await new Promise(r=>setImmediate(r))
 w.api.confirmCleanExamples()
 assert.match(get('pop').textContent,/供应商丁/)
 assert.doesNotMatch(get('pop').textContent,/供应商[甲乙丙]/)
 await w.api.cleanExamples()
 assert.deepEqual((await store.read()).directory.names,[names[0],names[1],names[2],null])
 assert.equal((await w.api.readBook()).opening[0],1234)
 w.api.confirmRemoveVendor(0);assert.match(get('pop').textContent,/确认停用/)
 w.api.confirmRemoveVendor(2);assert.match(get('pop').textContent,/确认停用/)
})
test('本机和示例只有老板界面，可在同一本账记采购、分次付款和作废',async t=>{
 const {w,get,store,input}=await pageFixture(t)
 assert.equal(get('role'),null)
 assert.ok(get('addVendor'))
 assert.equal(get('backup').hidden,false)
 w.api.create(0,0);input('weight','10');input('price','800');await w.api.submitEntry()
 assert.match(get('pop').textContent,/添加打款记录/)
 w.api.payment(0)
 input('from','付款公司1234');input('to','金行乙4321');input('who','经办人甲');input('amt','1000')
 get('form').requestSubmit();await new Promise(r=>setImmediate(r))
 const order=(await store.read()).rows[0]
 assert.ok(order.logs.every(([name])=>name==='老板'))
 assert.equal(order.pays[0].by,'经办人甲')
 assert.match(get('pop').textContent,/付款公司1234/)
 assert.match(get('pop').textContent,/作废此单/)
 w.api.payment(0);assert.equal(get('amt').value,'7000.00')
 get('pop').close();await w.api.toggleDemo(true);await w.api.switchBook(false)
 assert.equal(get('role'),null)
 assert.ok(get('addVendor'))
 assert.equal(get('backup').hidden,true)
 w.api.detail(0)
 assert.match(get('pop').textContent,/查看账户明细/)
})
test('老板首次采购后补建转入方，保留转出方、克重和原采购金额',async t=>{
 const {w,get,store,input}=await pageFixture(t,false)
 assert.equal(get('history').hidden,true)
 w.api.editLabels(-1);get('vendor').value='金行甲';await w.api.saveLabels()
 assert.equal(get('history').hidden,false)
 w.api.create(0,-1,true)
 assert.equal(w.api.sourceId(),0)
 input('weight','10.125');input('price','800');await w.api.submitEntry()
 w.api.create(1,0,true,10125)
 assert.match(get('pop').textContent,/添加转入方/)
 get('vendor').value='金行乙';await w.api.saveLabels()
 assert.equal(w.api.sourceId(),0)
 assert.equal(get('target').value,'1')
 assert.equal(get('weight').value,'10.125')
 await w.api.submitEntry()
 const snap=await store.read()
 assert.equal(snap.rows.length,2)
 assert.equal(snap.rows[0].total,810000)
 assert.equal(snap.rows[1].w,10125)
 assert.equal(snap.rows[1].a,0)
 assert.equal(snap.rows[1].b,1)
})
test('示例默认关闭，打开后账户明细只展示模拟尾号，桥接参数日志关闭',async t=>{
 const {w,get}=await pageFixture(t,false)
 assert.equal(get('bookToggle').hidden,true)
 await w.api.switchBook(false)
 assert.match(get('notice').textContent,/离线账本/)
 w.api.settings()
 assert.equal(get('demoSetting').checked,false)
 await w.api.toggleDemo(true)
 get('pop').close()
 await w.api.switchBook(false)
 w.api.detail(0)
 assert.match(get('pop').textContent,/尾号 0001/)
 assert.match(get('pop').textContent,/尾号 0002/)
 assert.doesNotMatch(get('pop').textContent,/\d{13,19}/)
 const config=JSON.parse(readFileSync('capacitor.config.json','utf8'))
 assert.equal(config.android.loggingBehavior??config.loggingBehavior,'none')
})

test('便携备份跨库恢复旧目录、付款图和作废单，损坏、过期写入和事务失败均不替换原账',async t=>{
 const {packBook,unpackBook,validateBook}=require('../src/portable.mjs')
 const from=await open(),to=await open()
 t.after(()=>{from.conn.close();to.conn.close()})
 const rows=fixture()
 rows[0].material='旧料'
 rows[0].pays[0].files.push(receipt(png))
 rows[2].voided='示例更正'
 await from.store.write(rows,opening,dir,0,encode)
 await to.store.write([],opening,dir,0,encode)
 const bytes=await packBook(from.store,1)
 const {book,summary}=await unpackBook(bytes)
 assert.deepEqual(summary,{accounts:4,rows:3,images:1,payments:1,net:500000})
 assert.deepEqual(book.directory.archived,[])
 const corrupted=JSON.parse(new TextDecoder().decode(bytes))
 corrupted.book.rows[0].w++
 await assert.rejects(unpackBook(new TextEncoder().encode(JSON.stringify(corrupted))))
 corrupted.version=4
 await assert.rejects(unpackBook(new TextEncoder().encode(JSON.stringify(corrupted))),/升级/)
 for(const damage of [
   b=>b.rows[0].files.push({url:'invalid'}),
   b=>b.rows[1].b=0,
   b=>b.rows[0].id='<html>',
   b=>b.rows[0].d='2026-02-31',
   b=>b.rows[0].pays[0].files[0].chars++,
   b=>b.directory.links[0].push(777),
   b=>b.images={}
 ]){
   const broken=structuredClone(book);damage(broken)
   assert.throws(()=>validateBook(broken))
 }
 await to.store.replace(book,1)
 const restored=await to.store.read()
 assert.equal(restored.revision,2)
 assert.equal(restored.rows[0].material,'旧料')
 assert.equal(restored.rows[2].voided,'示例更正')
 const image=restored.rows[0].pays[0].files[0]
 const original=await to.store.getImage(image)
 assert.equal(original,await encode(new Blob([png],{type:'image/png'})))
 await assert.rejects(to.store.replace(book,1),/conflict/)
 to.conn.exec("CREATE TRIGGER stop BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'test fault'); END;")
 await assert.rejects(to.store.replace(book,2),/test fault/)
 assert.deepEqual(await to.store.read(),restored)
 assert.equal(await to.store.getImage(image),original)
})
test('存料估值只计正结存，流水显示采购价，隐藏与历史日不泄露估值',async t=>{
 const {w,input,get}=await pageFixture(t)
 w.api.create(0,0)
 input('weight','3.001');input('price','800.5');input('material','旧料')
 await w.api.submitEntry()
 assert.match(get('rows').textContent,/旧料 · 800.5 元\/克/)
 w.api.create(3,1)
 input('weight','2')
 get('checks').querySelector('input').checked=true
 await w.api.submitEntry()
 get('pop').close()
 w.api.saveQuote({day:w.api.today(),cents:80050})
 assert.match(get('top').textContent,/存料约 ¥2,402.30/)
 w.api.mask()
 assert.doesNotMatch(get('top').textContent,/2,402/)
 assert.doesNotMatch(get('rows').textContent,/800.5/)
 w.api.mask()
 const cutoff=get('top').querySelector('.asof input')
 cutoff.value='2020-01-01';cutoff.onchange()
 assert.equal(get('top').querySelector('.valuation'),null)
})
test('对账按毫克显示差额，切换日期后清空上次对方报价',async t=>{
 const {w,input,get}=await pageFixture(t)
 w.api.create(0,0);input('weight','35');await w.api.submitEntry()
 w.api.showAccount(0);w.api.statement()
 input('reported','34.999');assert.match(get('difference').textContent,/多 0.001/)
 input('reported','35.001');assert.match(get('difference').textContent,/少 0.001/)
 input('reported','35');assert.match(get('difference').textContent,/一致/)
 input('reported','0.0001');assert.match(get('difference').textContent,/核对/)
 get('since').onchange();assert.equal(get('reported').value,'')
})
test('多家供应商转存途中可补建转入方，保留备注和克重',async t=>{
 const {w,input,get,store}=await pageFixture(t)
 w.api.create(0,0);input('weight','100');await w.api.submitEntry()
 w.api.create(1,0,true,100000);input('note','测试转存')
 w.api.openSupplier('target');input('pickSearch','临时展厅')
 w.api.quickVendor();await w.api.saveQuickVendor()
 assert.equal(get('target').value,'4')
 assert.equal(get('weight').value,'100.000')
 await w.api.submitEntry()
 const saved=await store.read()
 assert.equal(saved.rows[1].note,'测试转存')
 assert.equal(saved.directory.names[4],'临时展厅')
 assert.match(get('top').textContent,/100.000/)
 assert.equal(saved.rows[1].a,0)
 assert.equal(saved.rows[1].b,4)
})
test('建卡录入正负期初，按存料和欠料筛选，首笔后不再变更期初',async t=>{
 const {w,get,input,store}=await pageFixture(t,false)
 for(const [name,value] of [['甲展厅','20.123'],['乙料商','-0.001'],['丙展厅','']]){
   w.api.editLabels(-1);input('vendor',name);input('initialMg',value);await w.api.saveLabels()
 }
 assert.deepEqual((await store.read()).opening,[20123,-1,0])
 w.api.quickPick(-3)
 assert.match(get('cardGroup').textContent,/甲展厅/)
 assert.doesNotMatch(get('cardGroup').textContent,/乙料商/)
 w.api.quickPick(-4)
 assert.match(get('cardGroup').textContent,/乙料商/)
 assert.doesNotMatch(get('cardGroup').textContent,/甲展厅/)
 assert.match(get('top').querySelector('.big').textContent,/20.122/)
 w.api.create(0,0);input('weight','10');await w.api.submitEntry()
 w.api.editLabels(-1);assert.equal(get('initialMg'),null)
})
test('对账文本仅保留本卡和克重，凭证提醒可选',async t=>{
 const {w,input,get,choose}=await pageFixture(t)
 w.api.create(0,0);input('weight','100');input('price','777');input('note','示例内部说明');await w.api.submitEntry()
 w.api.create(1,0,true);choose('target',1);input('weight','30');await w.api.submitEntry()
 assert.equal(get('pendingTask').textContent,'')
 w.api.toggleReminders(true)
 assert.match(get('pendingTask').textContent,/待补凭证 2 笔/)
 w.api.showAccount(0);w.api.statement()
 const text=get('statementText').value
 assert.match(text,/转出 -30.000 克/)
 assert.match(text,/期末 70.000 克/)
 assert.doesNotMatch(text,/供应商乙|示例内部说明|777/)
})
test('同一往来方既存料又购料，销售分次实收、自用、按日汇总、停用和作废',async t=>{
 const {w,get,store,input,choose}=await pageFixture(t,false)
 const api=w.api
 const submit=async()=>{get('form').requestSubmit();await new Promise(r=>setImmediate(r))}
 api.editLabels(-1);input('vendor','甲行');input('initialMg','30');await api.saveLabels()
 api.create(5,-1,true)
 input('weight','10.001');input('price','801.1222')
 choose('buyer',0)
 assert.equal(get('buyer').value,'0')
 assert.equal(get('weight').value,'10.001')
 assert.equal(get('amount').value,'8012.02')
 input('day','2025-02-20')
 await api.submitEntry()
 assert.deepEqual([...api.balances(api.today())],[19999])
 api.receiptPayment(0)
 input('time','2025-02-21T11:10');input('amt','8012.03')
 assert.equal(get('form').checkValidity(),false)
 input('amt','2000.01');await submit()
 api.receiptPayment(0)
 assert.equal(get('amt').value,'6012.01')
 input('time','2025-02-22T11:15');await submit()
 assert.equal(api.tradeSummary('2025-02-20').all.sell.due,801202)
 assert.equal(api.tradeSummary('2025-02-21').all.sell.due,601201)
 assert.equal(api.tradeSummary('2025-02-22').all.sell.due,0)
 api.create(6,0,true)
 input('weight','1.501');input('usePurpose','加工用料')
 await api.submitEntry()
 assert.deepEqual([...api.balances(api.today())],[18498])
 api.editParty();input('partyName','甲行');await submit()
 assert.match(get('err').textContent,/同名档案/)
 input('partyName','客户<乙>');await submit()
 api.create(5,0,true)
 choose('buyer',1)
 input('weight','2');input('amount','1234.56');await api.submitEntry()
 assert.equal(api.tradeSummary(api.today()).all.sell.due,123456)
 api.stockReport()
 assert.match(get('report').textContent,/16\.498/)
 assert.match(get('report').textContent,/9,246\.58/)
 assert.match(get('report').textContent,/1,234\.56/)
 input('reportFrom','2025-02-21');input('reportTo','2025-02-21')
 get('reportTo').dispatchEvent(new w.Event('change'))
 assert.match(get('report').textContent,/2,000\.01/)
 assert.match(get('report').textContent,/6,012\.01/)
 await api.toggleParty(1)
 api.create(5,0,true);api.openSupplier('buyer')
 assert.doesNotMatch(get('pickList').textContent,/客户<乙>/)
 get('supplierPicker').close()
 api.partyList()
 assert.match(get('partyRows').textContent,/客户<乙> · 已停用/)
 api.voidForm(2);input('why','示例错单');await submit()
 assert.equal(api.tradeSummary(api.today()).all.sell.due,0)
 api.voidForm(0);input('why','示例错单');await submit()
 const snap=await api.readBook()
 assert.deepEqual(snap.directory.names,['甲行','客户<乙>'])
 assert.equal(snap.directory.profiles.length,2)
 assert.equal(snap.rows[0].pays.length,2)
 assert.equal(snap.rows[1].note,'加工用料')
 assert.equal(snap.rows[1].total,null)
 assert.deepEqual([...api.balances(api.today())],[28499,0])
 assert.equal((await store.read()).rows.length,3)
})
test('旧库约束迁移中断可回退，重试保留旧单、客户收款原图及自用，便携恢复拒绝错误引用',async t=>{
 const {ddl}=require('../src/storage.mjs')
 const {packBook,unpackBook,validateBook}=require('../src/portable.mjs')
 const {conn,store}=await open(),to=await open()
 t.after(()=>{conn.close();to.conn.close()})
 conn.exec('DROP TABLE journal;'+ddl.replace('BETWEEN 0 AND 6','BETWEEN 0 AND 4'))
 const rows=fixture()
 rows[0].files.push(receipt(png))
 await store.write(rows,opening,dir,0,encode)
 const original=store.db.execute
 store.db.execute=(sql,tx)=>{original(sql);if(tx===false)throw Error('migration fault')}
 await assert.rejects(store.init(),/migration fault/)
 assert.match(conn.prepare("SELECT sql FROM sqlite_master WHERE name='journal'").get().sql,/BETWEEN 0 AND 4/)
 assert.equal((await store.read()).rows.length,3)
 store.db.execute=original
 await store.init();await store.init()
 assert.ok(conn.prepare("SELECT 1 FROM sqlite_master WHERE name='journal_day'").get())
 const directory={...dir,customers:[{name:'测试客户',archived:false}]}
 const sale={...rows[2],i:3,id:'XS-4',t:5,total:125000,customer:0,note:'',pays:[{...rows[0].pays[0],amount:345,files:[receipt(png)]}]}
 const use={...rows[2],i:4,id:'ZY-5',t:6,note:'加工用料'}
 await store.write([sale,use],opening,directory,1,encode)
 const bytes=await packBook(store,2)
 assert.equal(JSON.parse(new TextDecoder().decode(bytes)).version,2)
 const {book,summary}=await unpackBook(bytes)
 assert.equal(summary.net,260000)
 assert.equal(summary.images,2)
 for(const mutate of [b=>b.rows[3].customer=2,b=>b.rows[3].pays[0].amount=125001,b=>b.rows[4].total=20,b=>b.rows[3].a=1]){
   const copy=structuredClone(book);mutate(copy);assert.throws(()=>validateBook(copy))
 }
 await to.store.replace(book,0)
 const snap=await to.store.read()
 for(const pic of [snap.rows[0].files[0],snap.rows[3].pays[0].files[0]])assert.equal(await to.store.getImage(pic),await encode(receipt(png).blob))
})

test('向个人回收、向公司买入、分别卖回，同一往来方的待收待付分开，库存只改指定卡',async t=>{
 const {w,get,store,input,choose}=await pageFixture(t,false)
 const api=w.api
 const submit=async()=>{get('form').requestSubmit();await new Promise(r=>setImmediate(r))}
 api.editLabels(-1);input('vendor','本店库存');input('profileType','本店');await api.saveLabels()
 api.editParty();input('partyName','个人甲');input('profileType','个人');await submit()
 api.create(0,-1,true,0,1)
 assert.equal(get('seller').value,'1')
 assert.equal(api.sourceId(),0)
 input('weight','10.001');input('price','700')
 await api.submitEntry()
 api.payment(0);input('payMethod','现金');input('amt','3000')
 assert.ok(get('from').disabled&&get('to').disabled)
 await submit()
 assert.match(get('pop').textContent,/现金/)
 api.create(5,-1,true,0,1)
 input('weight','2');input('price','850');await api.submitEntry()
 api.receiptPayment(1);input('amt','999.99');await submit()
 api.editLabels(-1);input('vendor','公司乙');input('profileType','公司');await api.saveLabels()
 api.create(0,-1,true)
 choose('seller',2);choose('source',0)
 assert.equal(get('seller').value,'2')
 input('weight','4.001');input('amount','2800');await api.submitEntry()
 api.create(5,0,true)
 api.openSupplier('buyer')
 assert.doesNotMatch(get('pickList').textContent,/本店库存/)
 assert.match(get('pickList').textContent,/公司乙/)
 api.chooseSupplier(2)
 input('weight','3');input('amount','2700');await api.submitEntry()
 const snap=await store.read()
 assert.deepEqual(snap.rows.map(r=>[r.t,r.a,r.b,r.buyer]),[[0,1,0,undefined],[5,0,0,1],[0,2,0,undefined],[5,0,0,2]])
 assert.deepEqual([...api.balances(api.today())],[9002,0,0])
 const {all,forParty}=api.tradeSummary(api.today())
 assert.equal(forParty(1).sell.due,70001)
 assert.equal(forParty(1).buy.due,400070)
 assert.equal(all.buy.due,680070)
 assert.equal(all.sell.due,340001)
 assert.equal(forParty(2).buy.weight,4001)
 assert.equal(forParty(2).sell.weight,3000)
 api.partyList()
 get('partyFilter').value='个人';get('partyFilter').onchange()
 assert.match(get('partyRows').textContent,/个人甲/)
 assert.doesNotMatch(get('partyRows').textContent,/公司乙/)
 api.editParty(1);input('partyName','个人丙');get('keepStock').checked=true;await submit()
 assert.match(get('cardGroup').textContent,/个人丙/)
 api.create(0,1);input('weight','1');await api.submitEntry()
 assert.equal(api.tradeSummary(api.today()).forParty(1).buy.unknown,1)
 assert.equal(api.tradeSummary(api.today()).forParty(1).buy.due,400070)
 await api.toggleParty(1)
 assert.doesNotMatch(get('cardGroup').querySelector('.tiles').textContent,/个人丙/)
 assert.deepEqual([...api.balances(api.today())],[9002,1000,0])
 api.create(0,0);api.openSupplier('seller')
 assert.doesNotMatch(get('pickList').textContent,/个人丙/)
 get('supplierPicker').close()
 api.mask()
 assert.doesNotMatch(get('top').textContent,/6,800|3,400/)
 const {packBook,unpackBook,validateBook}=require('../src/portable.mjs')
 const bytes=await packBook(store,(await store.read()).revision)
 assert.equal(JSON.parse(new TextDecoder().decode(bytes)).version,3)
 const {book}=await unpackBook(bytes)
 for(const damage of [b=>b.rows[0].a=0,b=>b.rows[3].buyer=0,b=>b.rows[3].buyer=99,b=>b.directory.profiles[0].stock=false,b=>b.directory.profiles[1].type='未知']){
   const copy=structuredClone(book);damage(copy);assert.throws(()=>validateBook(copy))
 }
})

test('旧版同名客户不自动合并，确认关联只更新映射，原图和历史编号跨库保留',async t=>{
 const {packBook,unpackBook}=require('../src/portable.mjs')
 const directory={names:['金行甲',null,'金行丙'],labels:[],links:[[],[],[]],log:[],archived:[],
   customers:[{name:'金行甲',archived:false},{name:'旧客户乙',archived:true}]}
 const purchase=fixture()[0],sale={...fixture()[2],t:5,a:0,b:0,i:1,id:'XS-02',customer:0,note:'',total:120000,
   pays:[{...purchase.pays[0],amount:20000,files:[receipt(png)]}]}
 const {w,store,get,input}=await pageFixture(t,{rows:[purchase,sale],opening:[0,0,0],directory})
 const api=w.api
 const before=await store.read()
 const upgraded=await api.readBook()
 assert.deepEqual([...upgraded.directory.names],['金行甲',null,'金行丙','金行甲（原客户）','旧客户乙'])
 assert.deepEqual([...upgraded.directory.legacyBuyers],[3,4])
 assert.deepEqual([...upgraded.directory.archived],[4])
 assert.deepEqual([...api.balances(api.today())],[420000,0,0,0,0])
 assert.equal(api.tradeSummary(api.today()).forParty(3).sell.due,100000)
 assert.equal(api.tradeSummary(api.today()).forParty(0).sell.due,0)
 assert.deepEqual(await store.read(),before)
 api.linkLegacyForm(3);input('linkTarget','0')
 assert.equal(get('form').checkValidity(),false)
 get('form').querySelector('input[type=checkbox]').checked=true
 const submit=async()=>{get('form').requestSubmit();await new Promise(r=>setImmediate(r))}
 const original=store.db.run
 store.db.run=(sql,...args)=>{original(sql,...args);if(sql.includes('book_state'))throw Error('write fault')}
 await submit()
 assert.deepEqual(await store.read(),before)
 assert.equal(api.tradeSummary(api.today()).forParty(0).sell.due,0)
 store.db.run=original
 await submit()
 const after=await store.read()
 assert.deepEqual(after.rows,before.rows)
 assert.deepEqual(after.directory.legacyBuyers,[0,4])
 assert.equal(after.directory.names[3],null)
 assert.equal(api.tradeSummary(api.today()).forParty(0).sell.due,100000)
 const {book}=await unpackBook(await packBook(store,after.revision))
 const to=await open()
 t.after(()=>to.conn.close())
 await to.store.replace(book,0)
 const restored=await to.store.read()
 assert.deepEqual(restored.directory.names,['金行甲',null,'金行丙',null,'旧客户乙'])
 assert.equal(await to.store.getImage(restored.rows[1].pays[0].files[0]),await encode(receipt(png).blob))
})

test('存料卡默认按非零结存和编号排列，自定义顺序独立于流水、原图和存料编号',async t=>{
 const rows=fixture()
 rows[0].files.push(receipt(png))
 const {w,get,store,input}=await pageFixture(t,{directory:dir,opening:[0,0,-1,0],rows})
 const api=w.api,ids=()=>Array.from(get('cardGroup').querySelectorAll('.tile'),el=>+el.dataset.card)
 const old=await store.read()
 assert.deepEqual(ids(),[0,2,3,1])
 api.sortCards()
 get('orderRows').children[3].querySelector('button').click()
 assert.deepEqual(ids(),[0,2,3,1])
 get('pop').close()
 assert.equal((await store.read()).directory.cardOrder,undefined)
 api.sortCards()
 get('orderRows').children[3].querySelector('button').click()
 const save=get('pop').querySelector('.foot .primary')
 const original=store.db.run
 store.db.run=(sql,...args)=>{original(sql,...args);if(sql.includes('book_state'))throw Error('fault')}
 await save.onclick()
 assert.match(get('err').textContent,/未保存/)
 assert.deepEqual(await store.read(),old)
 assert.deepEqual(ids(),[0,2,3,1])
 store.db.run=original
 await save.onclick()
 const ordered=await store.read()
 assert.deepEqual(ids(),[1,0,2,3])
 assert.deepEqual(ordered.directory.names,old.directory.names)
 assert.deepEqual(ordered.rows,old.rows)
 assert.deepEqual(ordered.opening,old.opening)
 assert.deepEqual((await api.readBook()).directory.cardOrder,ordered.directory.cardOrder)
 const {packBook,unpackBook,validateBook}=require('../src/portable.mjs')
 const {book}=await unpackBook(await packBook(store,ordered.revision))
 const copy=await open()
 t.after(()=>copy.conn.close())
 await copy.store.replace(book,0)
 const restored=await copy.store.read()
 assert.deepEqual(restored.directory.cardOrder,[1,0,2,3])
 assert.equal(await copy.store.getImage(restored.rows[0].files[0]),await encode(receipt(png).blob))
 for(const cardOrder of [[1,0,2,2],[0,1,2],[1,0,2,88],['1',0,2,3]]){
   assert.throws(()=>validateBook({...book,directory:{...book.directory,cardOrder}}))
 }
 api.create(0,1);input('weight','2');await api.submitEntry()
 assert.deepEqual(ids(),[1,0,2,3])
 get('pop').close()
 await api.toggleDemo(true);await api.switchBook(false)
 assert.match(get('notice').textContent,/示例账本/)
 await api.saveCardOrder([3,2,1,0])
 assert.deepEqual(ids(),[3,2,1,0])
 await api.saveCardOrder(null)
 assert.deepEqual(ids(),[0,2,3,1])
 await api.switchBook(true)
 assert.deepEqual(ids(),[1,0,2,3])
 api.sortCards()
 get('pop').querySelector('.order-tools button').click()
 await get('pop').querySelector('.foot .primary').onclick()
 assert.deepEqual(ids(),[0,1,2,3])
 assert.equal((await store.read()).directory.cardOrder,undefined)
})
test('筛选拖动保留隐藏卡位置，停用恢复和删除新增均不打乱其他卡',async t=>{
 const {w,get,store,input}=await pageFixture(t,{directory:dir,opening:[1000,0,1000,0],rows:[]})
 const api=w.api
 await api.saveCardOrder([1,2,3,0])
 api.quickPick(-3)
 await get('cardGroup').querySelector('.tiles').onreorder(1,0)
 const order=async()=>Array.from((await store.read()).directory.cardOrder)
 assert.deepEqual(await order(),[1,0,3,2])
 api.quickPick(-2)
 await api.removeVendor(0)
 assert.deepEqual(await order(),[1,0,3,2])
 await api.restoreVendor(0)
 assert.deepEqual(await order(),[1,0,3,2])
 await api.removeVendor(3)
 assert.deepEqual(await order(),[1,0,2])
 api.editLabels(-1);input('vendor','新存料卡');await api.saveLabels()
 assert.deepEqual(await order(),[1,0,2,4])
})

test('系统单选保留账本隔离，快速筛选与流水筛选彼此独立',async t=>{
 const {w,get,store}=await pageFixture(t)
 const menus=[]
 let reply=-1
 w.GoldNative.choose=async options=>{menus.push(options);return {index:reply}}
 const pick=async(selector,index)=>{
   reply=index
   await w.document.querySelector(selector+' .choice-trigger').onclick()
   return menus.at(-1)
 }
 await w.api.toggleDemo(true)
 const book=await pick('#bookToggle',-1)
 assert.equal(book.selected,1)
 assert.match(get('notice').textContent,/离线账本/)
 await pick('#bookToggle',0)
 assert.match(get('notice').textContent,/示例账本/)
 const quick=await pick('.scrollchips',1)
 assert.equal(quick.items[1],'有存料')
 assert.equal(w.document.querySelectorAll('.tile').length,3)
 const history=await pick('#filters',4)
 assert.equal(history.items.length,10)
 assert.equal(history.items[4],'转存')
 assert.equal(get('count').textContent,'2 笔')
 assert.equal(get('filters').querySelector('strong').textContent,'转存')
 assert.equal((await pick('#filters',-1)).selected,4)
 assert.equal(get('count').textContent,'2 笔')
 await pick('.scrollchips',0)
 assert.equal(w.document.querySelectorAll('.tile').length,4)
 assert.equal(get('count').textContent,'2 笔')
 await pick('#bookToggle',1)
 assert.match(get('notice').textContent,/离线账本/)
 assert.equal(get('filters').querySelector('strong').textContent,'全部')
 assert.equal((await store.read()).rows.length,0)
})

test('系统业务菜单、输入法和放弃确认支持取消、重复点击及无效结果',async t=>{
 const {w,get,input,store}=await pageFixture(t)
 const calls=[]
 let reply=5
 w.GoldNative.browser=false
 w.matchMedia=()=>({matches:true})
 w.GoldNative.choose=async options=>{calls.push(options);return {index:reply}}
 w.api.create()
 const pick=()=>w.document.querySelector('.kind-grid .choice-trigger').onclick()
 await pick()
 assert.equal(calls[0].items.length,7)
 assert.equal(get('kind').value,'5')
 assert.equal(w.document.querySelector('.kind-grid strong').textContent,'销售')
 assert.equal(get('weight').inputMode,'decimal')
 w.api.openSupplier('buyer')
 const selector=get('pickTags').querySelector('select')
 assert.equal(selector.options.length,4)
 selector.value='1'
 selector.dispatchEvent(new w.Event('change'))
 assert.equal(get('pickTags').querySelector('select').value,'1')
 w.handleLedgerBack()
 input('weight','3.215')
 for(reply of [-1,5,12,null,'0'])await pick()
 assert.equal(get('weight').value,'3.215')
 let done
 w.GoldNative.choose=options=>{calls.push(options);return new Promise(resolve=>{done=resolve})}
 w.handleLedgerBack()
 assert.equal(calls.at(-1).destructive,true)
 const count=calls.length
 w.handleLedgerBack()
 assert.equal(calls.length,count)
 done({index:-1})
 await new Promise(resolve=>setImmediate(resolve))
 assert.ok(get('pop').open)
 assert.equal(get('weight').value,'3.215')
 assert.equal(get('discardEntry').open,false)
 w.handleLedgerBack()
 done({index:0})
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(get('pop').open,false)
 assert.equal((await store.read()).rows.length,0)
})

test('原生菜单不可用时恢复原控件，迟到的确认不关闭新表单',async t=>{
 const {w,get,input}=await pageFixture(t)
 w.GoldNative.choose=async()=>{throw Error('unsupported')}
 await w.api.toggleDemo(true)
 await get('bookToggle').querySelector('.choice-trigger').onclick()
 assert.equal(get('realMode').hidden,false)
 assert.equal(get('demoMode').hidden,false)
 assert.equal(get('bookToggle').querySelector('.choice-trigger'),null)
 w.api.create()
 await w.document.querySelector('.kind-grid .choice-trigger').onclick()
 assert.equal(w.document.querySelectorAll('.kind-choice:not([hidden])').length,7)
 input('weight','2')
 w.handleLedgerBack()
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(get('discardEntry').open,true)
 w.handleLedgerBack()
 let done
 w.GoldNative.choose=()=>new Promise(resolve=>{done=resolve})
 w.handleLedgerBack()
 get('pop').close()
 w.api.create(5,0)
 input('weight','4')
 done({index:0})
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(get('pop').open,true)
 assert.equal(get('weight').value,'4')
})

const {makeReport}=require('../src/reports.mjs')
const {unzipSync,strFromU8}=require('fflate')
const reportSheet=(bytes,index=1)=>strFromU8(unzipSync(bytes)['xl/worksheets/sheet'+index+'.xml'])
async function exportFixture(t){
 const directory={names:['本店库存','公司甲','个人乙','公司丙'],links:[[],[],[],[]],labels:[],log:[],archived:[2],
   profiles:[{type:'本店',stock:true},{type:'公司',stock:true},{type:'个人',stock:false},{type:'公司',stock:true}],legacyBuyers:[2]}
 const row=(i,t,a,b,extra={})=>({i,id:'GL-'+i,d:'2026-01-'+String(i+1).padStart(2,'0'),t,a,b,w:11234,files:[],logs:[],pays:[],note:'内部备注',...extra})
 const pay=(time,amount)=>({time:time+' 11:10',from:'不导出户名',to:'现金',by:'不导出经办人',amount,files:[]})
 const rows=[
   row(0,0,1,0,{price:10.1234,total:11373,pays:[pay('2026-01-01',2300),pay('2026-01-05',9000)]}),
   row(1,5,1,1,{customer:0,total:55011,pays:[pay('2026-01-03',10000)]}),
   row(2,1,0,1),row(3,6,0,0),row(4,0,1,3,{total:5000,voided:'登记错误'}),
   row(5,0,1,3),row(6,5,0,0,{buyer:1,total:12000}),row(7,4,0,0),row(8,3,1,1),row(9,2,1,1)
 ]
 const {w,get,store,input}=await pageFixture(t,{directory,rows,opening})
 const files=[]
 w.GoldNative.makeReport=makeReport
 w.GoldNative.saveReport=async file=>{files.push(file);return {verified:true}}
 const change=(id,value)=>{get(id).value=value;get(id).onchange()}
 const save=async()=>{await get('exportSave').onclick();return files.at(-1)}
 return {w,get,store,files,change,input,save}
}

test('默认全账 Excel 含全部业务、作废状态、分次收付款和数值，报表不改账',async t=>{
 const {w,get,store,change,save}=await exportFixture(t)
 const before=await store.read()
 w.api.exportJournal()
 assert.equal(get('exportFormat').value,'xlsx')
 assert.match(get('exportPreview').textContent,/10 笔流水/)
 const file=await save()
 assert.match(file.name,/全账.*\.xlsx$/)
 const sheet=reportSheet(file.bytes),payments=reportSheet(file.bytes,2)
 assert.match(sheet,/autoFilter ref="A3:P13"/)
 for(const label of ['采购','转存','存入','取出','兑换','销售','自用','内部备注','已作废','未定价'])assert.ok(sheet.includes(label))
 assert.match(sheet,/<c r="G4" s="5"><v>11.234<\/v>/)
 assert.match(sheet,/<c r="I4" s="6"><v>10.1234<\/v>/)
 assert.match(sheet,/<c r="L4" s="4"><v>0.73<\/v>/)
 assert.match(sheet,/待收 570.11 元 +待付 0.73 元/)
 assert.match(payments,/autoFilter ref="A3:G6"/)
 assert.doesNotMatch(sheet+payments,/不导出户名|不导出经办人|登记错误/)
 change('exportTo','2026-01-03')
 const limited=await save()
 assert.match(reportSheet(limited.bytes),/待付 90.73 元/)
 assert.doesNotMatch(reportSheet(limited.bytes,2),/2026-01-05/)
 change('exportFrom','2026-01-04')
 assert.ok(get('exportSave').disabled)
 assert.deepEqual(await store.read(),before)
})

test('单方和批量导出按实际买卖对象分文件，兼容旧客户、停用档案和筛选后保留勾选',async t=>{
 const {w,get,files,change,save,input}=await exportFixture(t)
 w.api.exportJournal(2)
 assert.equal(get('exportScope'),null)
 const one=await save()
 const single=reportSheet(one.bytes)
 assert.match(single,/个人乙/)
 assert.match(single,/GL-1/)
 assert.doesNotMatch(single,/本店库存|公司甲|内部备注|GL-0/)
 assert.match(reportSheet(one.bytes,2),/收款/)
 w.api.exportJournal(null,true)
 assert.equal(get('exportList').querySelector('[value="3"]').disabled,true)
 assert.equal(get('exportSave').disabled,true)
 const select=()=>get('exportPeople').querySelector('button').click()
 change('exportType','公司');select()
 change('exportType','个人');input('exportSearch','gr');select()
 assert.match(get('exportSave').textContent,/2 份/)
 const zip=await save()
 const entries=Object.entries(unzipSync(zip.bytes))
 assert.equal(entries.length,2)
 for(const [name,bytes] of entries){
   const s=reportSheet(bytes)
   if(name.includes('个人乙'))assert.equal(s,single)
   else{
     assert.match(name,/公司甲/)
     for(const id of [0,5,6])assert.ok(s.includes('GL-'+id))
     assert.doesNotMatch(s,/GL-[1234]|个人乙|公司丙|内部备注/)
   }
 }
 change('exportFormat','csv')
 const csvZip=unzipSync((await save()).bytes)
 assert.ok(Object.keys(csvZip).every(name=>name.endsWith('.csv')))
 await get('exportList').onclick({target:get('exportList').querySelector('[data-only="2"]')})
 assert.match(files.at(-1).name,/个人乙.*\.csv$/)
 assert.doesNotMatch(strFromU8(files.at(-1).bytes),/公司甲|内部备注/)
})

test('CSV 保留中文、小数及带换行引号的文本，防止表格公式与压缩包路径注入',()=>{
 const rows=[{id:'GL-1',t:0,d:'2026-01-01',partner:' =2+1',w:1234,price:16.2,total:2002,note:'@测试, "甲"\n乙',pays:[]}]
 const request={groups:[{rows}],format:'csv',from:'2026-01-01',to:'2026-01-01'}
 const csv=makeReport(request)
 assert.deepEqual([...csv.bytes.slice(0,3)],[239,187,191])
 const text=strFromU8(csv.bytes)
 assert.ok(text.includes(`"' =2+1"`))
 assert.ok(text.includes(`"'@测试, ""甲""\n乙"`))
 assert.match(text,/1.234,,16.2000,20.02/)
 const xlsx=makeReport({...request,format:'xlsx',groups:[{party:'../甲&乙',rows},{party:'..\\甲&乙',rows}]})
 const files=Object.entries(unzipSync(xlsx.bytes))
 assert.equal(files.length,2)
 for(const [name,bytes] of files){
   assert.doesNotMatch(name,/[\\/]/)
   const sheet=reportSheet(bytes)
   assert.match(sheet,/甲&amp;乙/)
   assert.doesNotMatch(sheet,/<f[ >]/)
 }
})

test('报表保存时防止重复操作，取消和保存失败均可原样重试，隐藏数字时不直接导出',async t=>{
 const {w,get,save,files}=await exportFixture(t)
 w.api.mask();w.api.exportJournal()
 assert.equal(get('exportSave'),null)
 w.api.mask();w.api.exportJournal(1)
 let done,attempts=0
 w.GoldNative.saveReport=()=>{attempts++;return new Promise(resolve=>{done=resolve})}
 const pending=save()
 await save()
 assert.equal(attempts,1)
 assert.equal(w.handleLedgerBack(),true)
 done({cancelled:true});await pending
 assert.match(get('exportState').textContent,/取消/)
 w.GoldNative.saveReport=async()=>{throw Error('write')}
 await save()
 assert.match(get('exportState').textContent,/未完成/)
 assert.equal(get('pop').inert,false)
 w.GoldNative.saveReport=async file=>{files.push(file);return {verified:true}}
 assert.match((await save()).name,/公司甲/)
})

test('Excel 内嵌图号按单据和分次收付款对应，截止日以后的凭证不写入文件',()=>{
 const picture=n=>({bytes:Uint8Array.of(n),width:350,height:900,type:'微信确认'})
 const payment=n=>({sequence:n,time:'2026-01-0'+n+' 10:00',amount:100,pictures:[picture(n)]})
 const rows=[{id:'GL-2',t:0,d:'2026-01-01',partner:'甲',w:1200,total:400,pictures:[picture(0)],pays:[payment(1),payment(2),payment(3)]}]
 const request={groups:[{rows}],format:'xlsx',from:'2026-01-01',to:'2026-01-02'}
 const plain=unzipSync(makeReport(request).bytes)
 assert.ok(!Object.keys(plain).some(k=>k.includes('media/')||k.includes('sheet3')))
 const file=makeReport({...request,includeImages:true})
 const parts=unzipSync(file.bytes)
 assert.deepEqual(Object.keys(parts).filter(k=>k.includes('/media/')).map(k=>parts[k][0]),[0,1,2])
 assert.match(reportSheet(file.bytes),/图 1–3/)
 assert.match(reportSheet(file.bytes,2),/凭证图片&apos;!A6/)
 assert.match(reportSheet(file.bytes,3),/第 2 笔付款/)
 assert.doesNotMatch(reportSheet(file.bytes,3),/第 3 笔付款/)
 assert.match(strFromU8(parts['xl/drawings/drawing1.xml']),/<xdr:row>5<\/xdr:row>/)
 const csv=makeReport({...request,format:'csv',includeImages:true})
 assert.doesNotMatch(strFromU8(csv.bytes),/凭证图片|微信确认/)
})

test('按往来方选配转存，双方各列一次且方向相反，默认不附图',async t=>{
 const {w,get}=await pageFixture(t,{directory:dir,rows:fixture(),opening})
 let file
 w.GoldNative.makeReport=makeReport
 w.GoldNative.saveReport=async result=>{file=result}
 w.api.exportJournal(null,true)
 assert.equal(get('exportImages').checked,false)
 get('exportTransfers').click()
 get('exportPeople').querySelector('button').click()
 await get('exportSave').onclick()
 const files=Object.entries(unzipSync(file.bytes))
 assert.equal(files.length,2)
 for(const [name,bytes] of files){
   const text=reportSheet(bytes)
   assert.equal(text.match(/ZC261224-002/g).length,1)
   if(name.includes('甲')){
     assert.match(text,/从对方转出/)
     assert.doesNotMatch(text,/供应商丁/)
   }else{
     assert.match(text,/转入对方/)
     assert.doesNotMatch(text,/供应商甲/)
   }
 }
})

test('凭证复核可返回和逐张排除，读取失败不会静默导出缺图文件',async t=>{
 const {w,get,store}=await pageFixture(t,{directory:dir,rows:fixture(),opening})
 const row=(await store.read()).rows[0]
 row.files.push(receipt(png))
 row.pays[0].files.push(receipt(png))
 await store.write([row],opening,dir,1,encode)
 await w.api.toggleDemo(true)
 await w.api.switchBook(false)
 await w.api.switchBook(true)
 const saved=[]
 w.GoldNative.makeReport=makeReport
 w.GoldNative.saveReport=async file=>saved.push(file)
 w.api.exportJournal()
 get('exportImages').click()
 const review=()=>get('exportSave').onclick()
 let pending=review()
 assert.match(get('proofCount').textContent,/2 \/ 2/)
 assert.equal(w.handleLedgerBack(),true)
 await pending
 assert.equal(get('proofReview'),null)
 assert.equal(saved.length,0)
 pending=review()
 get('proofItems').querySelector('input').click()
 assert.match(get('proofCount').textContent,/1 \/ 2/)
 const original=store.getImage
 store.getImage=async()=>{throw Error('missing')}
 get('proofConfirm').click()
 await pending
 assert.equal(saved.length,0)
 assert.match(get('exportState').textContent,/无法读取凭证.*第 1 笔付款/)
 store.getImage=original
 pending=review()
 get('proofNone').click()
 get('proofConfirm').click()
 await pending
 assert.equal(saved.length,1)
 assert.ok(!unzipSync(saved[0].bytes)['xl/worksheets/sheet3.xml'])
 assert.equal(await store.getImage(row.files[0]),await encode(receipt(png).blob))
})
test('联网端不打开本机库，取消重连、断网、刷新和退出均无离线回退',async t=>{
 let opened=0,resolve,loggedOut=false,unavailable=false
 const account={
   origin:'https://ledger.example.org',
   async read(){
     if(unavailable)throw Error('offline')
     return {username:'测试成员',revision:0,balances:[],opening:[],rows:[],
       directory:{names:[],profiles:[],archived:[],labels:[],log:[],links:[],legacyBuyers:[]}}
   },
   async submit(){throw Error('offline')},
   async logout(){loggedOut=true}
 }
 const {w,get,input}=await pageFixture(t,false,{
   serverOnly:true,configurable:true,endpoint:account.origin,
   open(){opened++;throw Error('local')},
   recall:()=>new Promise(done=>{resolve=done}),
   remember:async()=>{},serviceAt:()=>({login:async()=>account})
 })
 assert.equal(w.handleLedgerBack(),true)
 resolve(account)
 await new Promise(done=>setImmediate(done))
 assert.ok(get('signIn'))
 input('username','测试成员')
 input('password','虚构的登录密码仅供界面测试使用')
 await w.api.connectAccount(false)
 assert.match(get('notice').textContent,/企业账本/)
 assert.equal(get('signIn'),null)
 w.api.settings()
 assert.equal(get('demoSetting'),null)
 w.api.toggleReminders(true)
 w.api.editLabels(-1)
 input('vendor','测试卡')
 await w.api.saveLabels()
 assert.match(get('err').textContent,/未能确认/)
 assert.equal(get('vendor').value,'测试卡')
 get('pop').close()
 unavailable=true
 await w.api.refreshOnline()
 await w.api.switchBook(true)
 assert.match(get('notice').textContent,/企业账本/)
 await w.api.leaveOnline()
 assert.ok(get('signIn'))
 assert.ok(loggedOut)
 assert.equal(get('top').textContent,'')
 assert.equal(w.localStorage.length,0)
 assert.equal(opened,0)
})

test('提回本店从空库存卡开始，取消建卡保留草稿，保存只写一张转存单',async t=>{
 const {w,get,store,input}=await pageFixture(t,false)
 const api=w.api
 api.editLabels(-1);input('vendor','示例甲');input('initialMg','100');await api.saveLabels()
 await w.pickupMenu(get('top').querySelector('.actions button'))
 get('pop').querySelector('.action').click()
 assert.equal(api.sourceId(),0)
 assert.match(get('targetBtn').textContent,/建立本店库存/)
 input('weight','30');input('note','提回')
 api.openSupplier('target')
 assert.equal(get('quickName').value,'本店库存')
 assert.equal(get('quickType').options.length,1)
 assert.equal(get('quickType').value,'本店')
 w.handleLedgerBack()
 assert.equal(get('weight').value,'30')
 assert.equal(get('target').value,'')
 api.openSupplier('target');await api.saveQuickVendor()
 assert.equal(get('target').value,'1')
 assert.equal(get('note').value,'提回')
 assert.match(get('stockPreview').textContent,/100.000 克 · 不变/)
 assert.equal(get('useAll').textContent,'全部提金')
 api.fillAll();assert.equal(get('weight').value,'100.000')
 input('weight','30')
 await Promise.all([api.submitEntry(),api.submitEntry()])
 const {rows,directory}=await store.read()
 assert.equal(directory.profiles[1].type,'本店')
 assert.equal(rows.length,1)
 assert.deepEqual([rows[0].t,rows[0].a,rows[0].b,rows[0].w],[1,0,1,30000])
 assert.deepEqual([...api.balances(api.today())],[70000,30000])
 api.stockReport()
 assert.match(get('report').textContent,/期末净结存100.000 克/)
 api.voidForm(0);input('why','更正');get('form').requestSubmit()
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual([...api.balances(api.today())],[100000,0])
 assert.equal((await store.read()).rows[0].voided,'更正')
})

test('提金原生菜单取消和迟到回调无效，多张本店卡只列启用的本店，全部提金换卡清空',async t=>{
 const {w,get,input,choose,store}=await pageFixture(t,false)
 const api=w.api
 for(const [name,type] of [['甲','公司'],['乙','个人'],['库存甲','本店'],['库存乙','本店'],['停用库存','本店']]){
   api.editLabels(-1);input('vendor',name);input('profileType',type);input('initialMg','1.234');await api.saveLabels()
 }
 await api.removeVendor(4)
 const open=()=>w.pickupMenu(get('top').querySelector('.actions button'))
 w.GoldNative.choose=async()=>({index:-1})
 await open()
 assert.equal(get('pop').open,false)
 let done
 w.GoldNative.choose=()=>new Promise(resolve=>{done=resolve})
 const pending=open()
 api.showAccount(1);done({index:0});await pending
 assert.equal(get('pop').open,false)
 w.GoldNative.choose=async options=>{
   assert.equal(options.title,'提金去向')
   return {index:0}
 }
 await open()
 assert.equal(api.sourceId(),1)
 assert.equal(get('target').value,'')
 api.openSupplier('target')
 assert.equal(get('pickList').querySelectorAll('.pickitem').length,2)
 api.chooseSupplier(0);api.chooseSupplier(4)
 assert.equal(get('target').value,'')
 api.chooseSupplier(2)
 api.fillAll();assert.equal(get('weight').value,'1.234')
 choose('source',0);assert.equal(get('weight').value,'')
 api.fillAll();input('day','2024-01-01');assert.equal(get('weight').value,'')
 input('weight','1')
 get('target').value='1'
 await api.submitEntry()
 assert.equal((await store.read()).rows.length,0)
 get('pop').close()
 api.showAccount(2)
 let items
 w.GoldNative.choose=async options=>{items=options.items;return {index:-1}}
 await open()
 assert.ok(items.every(item=>!item.includes('提回本店')))
})

test('账外取出与转存、销售、兑换或自用重复扣料须再次核对，作废或换卡后不误报',async t=>{
 const {w,get,input,choose,store}=await pageFixture(t,false)
 const api=w.api
 for(const name of ['示例甲','示例乙']){
   api.editLabels(-1);input('vendor',name);input('initialMg','50');await api.saveLabels()
 }
 api.showAccount(0)
 const pick=async label=>{
   w.GoldNative.choose=async({items})=>({index:items.findIndex(s=>s.startsWith(label))})
   await w.pickupMenu(get('top').querySelector('.actions button'))
 }
 await pick('转到账外')
 assert.equal(get('useAll').hidden,false)
 api.fillAll();assert.equal(get('weight').value,'50.000')
 input('weight','10')
 assert.match(get('stockPreview').textContent,/转到账外后全账 90.000 克/)
 await api.submitEntry()
 for(const label of ['转存他处','加工或自用','兑换','直接销售']){
   get('pop').close()
   if(label==='兑换')api.create(4,0,true)
   else await pick(label)
   if(label==='转存他处')choose('target',1)
   if(label==='直接销售'){choose('buyer',1);input('price','820')}
   input('weight','10')
   assert.match(get('checks').textContent,/取出单 QC.*请勿重复扣料/)
   await api.submitEntry()
   assert.equal((await store.read()).rows.length,1)
   input('weight','10.001')
   assert.equal(get('checks').textContent,'')
 }
 input('weight','10')
 get('checks').querySelector('input').checked=true
 await api.submitEntry()
 assert.deepEqual([...api.balances(api.today())],[30000,50000])
 assert.equal(api.tradeSummary(api.today()).all.sell.due,820000)
 api.create(3,1,true);input('weight','10')
 assert.equal(get('checks').textContent,'')
 api.voidForm(0);input('why','重复取出');get('form').requestSubmit()
 await new Promise(resolve=>setImmediate(resolve))
 api.create(3,0,true);input('weight','10')
 assert.match(get('checks').textContent,/销售单 XS/)
 api.create(6,0,true);input('weight','10')
 assert.equal(get('checks').textContent,'')
})

test('单日核对按收付日计跨日款和预付，转存分卡抵消，核对金额不记账',async t=>{
 const [buy,move]=fixture()
 buy.d='2025-01-03'
 buy.pays[0].time='2025-01-02 10:10';buy.pays[0].amount=10001
 move.d='2025-01-02'
 const sale={...buy,i:2,d:'2025-01-01',id:'XS-3',t:5,buyer:1,w:1000,total:3000,
   pays:[{...buy.pays[0],to:'现金',time:'2025-01-02 09:30',amount:2021}]}
 const voided={...buy,i:3,d:move.d,id:'CG-4',voided:'重复'}
 const directory={...dir,profiles:names.map(()=>({type:'公司',stock:true})),archived:[3],legacyBuyers:[]}
 const {w,get,input,store}=await pageFixture(t,{rows:[buy,move,sale,voided],directory,opening:[301000,0,0,0]})
 const before=await store.read()
 const single=()=>{
   w.api.stockReport()
   input('reportFrom',move.d);input('reportTo',move.d)
   get('reportTo').dispatchEvent(new w.Event('change'))
 }
 single()
 const text=get('report').textContent
 assert.match(text,/账上实收¥20.21/)
 assert.match(text,/本期实付¥100.01/)
 assert.match(text,/本期采购额¥0.00/)
 assert.match(text,/期末待收¥9.79/)
 assert.match(text,/收付款明细 · 2 笔.*XS-3.*CG261224-001/)
 assert.doesNotMatch(text,/CG-4|0012|0034/)
 assert.match(text,/甲0.000 克 · 变动 -300.000/)
 assert.match(text,/丁（已停用）300.000 克 · 变动 \+300.000/)
 assert.match(text,/期末净结存300.000 克/)
 input('actual0','100');input('actual5','20.22')
 assert.match(get('gap0').textContent,/多 ¥0.01/)
 assert.match(get('gap5').textContent,/少 ¥0.01/)
 input('actual5','20.21')
 assert.equal(get('gap5').textContent,'金额一致')
 input('actual0','100.001')
 assert.match(get('gap0').textContent,/两位小数/)
 input('reportTo',buy.d);get('reportTo').dispatchEvent(new w.Event('change'))
 assert.equal(get('actual0'),null)
 w.api.mask();single()
 assert.equal(get('actual5'),null)
 assert.doesNotMatch(get('report').textContent,/¥|300\.000|20\.21/)
 assert.deepEqual(await store.read(),before)
})

test('补登旧采购按今天默认付款，拒绝未来日期，仍可登记先付款后采购',async t=>{
 const [buy]=fixture()
 buy.d='2025-01-03';buy.pays=[]
 const {w,get,input,store}=await pageFixture(t,{rows:[buy],directory:dir,opening})
 w.api.payment(0);input('payMethod','现金')
 assert.equal(get('time').value.slice(0,10),w.api.today())
 input('time','2099-02-01T10:00')
 assert.equal(get('form').checkValidity(),false)
 input('time','2025-01-02T12:00');get('form').requestSubmit()
 await new Promise(r=>setImmediate(r))
 assert.equal((await store.read()).rows[0].pays[0].time,'2025-01-02 12:00')
 w.api.stockReport()
 assert.equal(get('reportFrom').value,'2025-01-02')
})

test('便携备份可单独核验，旧文件、同版本不同内容、损坏和取消均不覆盖或误报',async t=>{
 const portable=require('../src/portable.mjs')
 const rows=fixture()
 rows[0].pays[0].files=[receipt(png)]
 const {w,get,store}=await pageFixture(t,{rows,directory:dir,opening})
 let bytes
 Object.assign(w.GoldNative,portable,{savePortable:async data=>{bytes=data}})
 const before=await store.read()
 const verify=async file=>{
   w.api.manage()
   const input=get('verifyBook')
   Object.defineProperty(input,'files',{value:file?[{size:file.length,arrayBuffer:async()=>file}]:[]})
   await w.api.importPortable(input,true)
 }
 w.api.manage();await w.api.exportPortable()
 assert.doesNotMatch(get('notice').textContent,/上次核验/)
 await verify(null)
 assert.equal(get('transferState').textContent,'')
 await verify(bytes.slice(0,-1))
 assert.match(get('transferState').textContent,/未改动/)
 const other=structuredClone(before)
 other.rows[0].note='另一份账'
 await verify(await portable.packBook({...store,read:async()=>other,getImage:f=>store.getImage(f)},1))
 assert.match(get('pop').textContent,/版本不同/)
 const changed=await portable.packBook({read:()=>store.read(),getImage:async f=>(await store.getImage(f)).replace('iVBOR','iVBOX')},1)
 await verify(changed)
 assert.match(get('pop').textContent,/版本不同/)
 assert.equal(w.localStorage.getItem('verified-backup'),null)
 await verify(bytes)
 assert.match(get('pop').textContent,/与本机当前版本一致/)
 assert.equal(get('form'),null)
 assert.match(get('notice').textContent,/上次核验便携备份/)
 assert.deepEqual(await store.read(),before)
 assert.equal(await store.getImage(before.rows[0].pays[0].files[0]),await encode(receipt(png).blob))
 w.api.voidForm(0);get('why').value='模拟重记';get('form').requestSubmit()
 await new Promise(r=>setImmediate(r))
 await verify(bytes)
 assert.match(get('pop').textContent,/版本不同/)
 assert.match(get('notice').textContent,/此后有改动/)
 assert.equal((await store.read()).rows[0].voided,'模拟重记')
})

test('补图时文件读失败或中止会回滚，重选后只保存一次并可回读原图',async t=>{
 const {w,get,store}=await pageFixture(t,{rows:fixture(),directory:dir,opening})
 const api=w.api,source=receipt(png).blob
 source.name='sample.png'
 w.URL.createObjectURL=()=> 'blob:sample'
 w.Image=class{async decode(){}}
 const original=await store.read()
 for(const event of ['onerror','onabort']){
   w.FileReader=class{readAsDataURL(){this[event]()}}
   api.attach(1,-1)
   await api.readFiles([source])
   await api.saveFiles(1,-1)
   assert.match(get('err').textContent,/凭证未保存.*重新从本机选择/)
   assert.deepEqual(await store.read(),original)
 }
 w.FileReader=class{async readAsDataURL(blob){this.result=await encode(blob);this.onload()}}
 api.attach(1,-1)
 await api.readFiles([source])
 await api.saveFiles(1,-1)
 const snap=await store.read()
 assert.equal(snap.revision,original.revision+1)
 assert.equal(snap.rows[1].files.length,1)
 assert.equal(await store.getImage(snap.rows[1].files[0]),await encode(source))
})

test('联网端保留编辑中的草稿，后台暂停轮询，提交后响应丢失不误报成功',async t=>{
 let reads=0,checks=0,writes=0,remoteRevision=0
 const account={
   origin:'https://ledger.example.org',
   async read(){
     reads++
     return {username:'测试甲',revision:remoteRevision,opening:[],balances:[],rows:[],
       directory:{names:[],profiles:[],links:[],archived:[],labels:[],legacyBuyers:[],log:[]}}
   },
   async head(){checks++;return {revision:remoteRevision}},
   async submit(rev,cmd){
     assert.equal(cmd.action,'directory')
     assert.equal(rev,0)
     if(rev!==remoteRevision)throw Object.assign(Error('conflict'),{status:409})
     remoteRevision++
     writes++
     throw Error('lost response')
   }
 }
 const {w,get,input}=await pageFixture(t,false,{
   serverOnly:true,configurable:true,endpoint:account.origin,recall:async()=>account
 })
 assert.equal(reads,1)
 w.api.editLabels(-1)
 input('vendor','模拟存料卡')
 input('initialMg','1.234')
 const field=get('vendor')
 await Promise.all([w.api.saveLabels(),w.api.saveLabels()])
 assert.equal(writes,1)
 assert.match(get('err').textContent,/未能确认/)
 assert.match(get('notice').textContent,/版本 0/)
 const visibility=async hidden=>{
   Object.defineProperty(w.document,'hidden',{configurable:true,value:hidden})
   w.document.dispatchEvent(new w.Event('visibilitychange'))
   await new Promise(done=>setImmediate(done))
 }
 await visibility(true)
 assert.equal(checks,0)
 await visibility(false)
 assert.equal(checks,1)
 assert.match(get('remoteState').textContent,/新版本/)
 await w.api.saveLabels()
 assert.match(get('err').textContent,/其他设备已更新/)
 assert.equal(writes,1)
 assert.equal(reads,1)
 assert.equal(get('vendor'),field)
 assert.equal(field.value,'模拟存料卡')
 assert.equal(get('initialMg').value,'1.234')
 assert.ok(get('pop').open)
})

test('联网首页只取近期流水，取消和跨版本分页不污染全账，导出和报表用完整快照',async t=>{
 const {remoteService}=require('../src/remote.mjs')
 const rows=Array.from({length:107},(_,i)=>({
   i,id:'CG260102-'+(i+1),d:'2026-01-02',t:0,a:0,b:0,w:100,
   price:10,total:100,note:'',logs:[],files:[],pays:[]
 }))
 const summary={username:'模拟成员',revision:108,entries:107,receipts:true,
   directory:{names:['模拟甲'],profiles:[{type:'公司',stock:true}],links:[[]],labels:[],archived:[],log:[]},
   opening:[0],balances:[10700],before:57,rows:rows.slice(57)}
 let requests=0,mode='ok',resume
 const client=remoteService('https://ledger.example.org',async url=>{
   requests++
   if(url.endsWith('/summary'))return Response.json(summary)
   if(mode==='pause')await new Promise(resolve=>{resume=resolve})
   if(mode==='conflict')return new Response(null,{status:409})
   const [revision,end,limit]=url.split('/').slice(-3).map(Number)
   const before=Math.max(0,end-limit)
   return Response.json({revision,entries:107,before,rows:rows.slice(before,end)})
 }).session('a'.repeat(64))
 const {w,get}=await pageFixture(t,false,{serverOnly:true,configurable:true,endpoint:client.origin,recall:async()=>client})
 assert.equal(requests,1)
 assert.equal(get('top').querySelectorAll('.recent button.entry').length,50)
 assert.match(get('top').querySelector('.big').textContent,/10.700/)
 assert.equal(get('history').hidden,true)
 await w.api.browseHistory(-1)
 assert.match(get('top').textContent,/第 8 至 57 笔/)
 mode='pause'
 const stale=w.api.openHistory()
 assert.equal(w.handleLedgerBack(),true)
 resume()
 await stale
 assert.equal(get('history').hidden,true)
 assert.match(get('remoteState').textContent,/取消/)
 mode='conflict'
 await w.api.openHistory()
 assert.match(get('remoteState').textContent,/账本已更新/)
 assert.equal(get('history').hidden,true)
 mode='ok'
 await w.api.openHistory()
 assert.equal(get('count').textContent,'107 笔')
 assert.equal(get('rows').querySelectorAll('button.entry').length,100)
 const report=w.api.tradeSummary('2026-01-02').all.buy
 assert.deepEqual([report.count,report.weight,report.due],[107,10700,10700])
 w.api.exportJournal()
 assert.match(get('exportPreview').textContent,/107 笔流水/)
})
