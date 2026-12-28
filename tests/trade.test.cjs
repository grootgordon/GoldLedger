const {test}=require('node:test')
const assert=require('node:assert/strict')
const {execute}=require('../server/ledger.mjs')
const {createEntry,addPayment,applyWeight}=require('../server/db/trade.mts')

const time='2024-03-01 11:30'
const base={t:0,a:0,b:1,d:'2024-02-29',w:1000}
function book(){
  return {revision:3,entries:0,opening:[0,700,0],balances:[0,700,0],directory:{
    names:['示例甲','示例乙','示例丙'],archived:[],links:[[],[],[]],labels:[],log:[],legacyBuyers:[],
    profiles:[{type:'公司',stock:true},{type:'本店',stock:true},{type:'个人',stock:false}]
  }}
}
const invalid={status:422}

test('计价在毫克与万分之一元相乘后一次舍入，手填总额、未定价和上限各自生效',()=>{
  const state=book()
  for(const [input,expected] of [
    [{},null],[{price:1,w:5},1],[{price:1,w:15},2],[{price:1,w:14},1],
    [{price:12.3456,w:125000},154320],[{price:0.0001,w:50000},1],
    [{price:1,w:5,manual:true,total:7},7],[{price:2,total:1},200],[{total:99999999900},99999999900]
  ])assert.equal(createEntry(state,{...base,...input},time).total,expected)
  for(const input of [
    {w:1.1},{w:'20'},{w:0},{w:99999999001},{price:1,w:4},{price:0},{price:1.00001},
    {total:0},{total:1.2},{total:99999999901},{price:999999,w:99999999000},
    {t:5,a:1,buyer:2},{d:'2023-02-29'},{d:'2024-03-02'},{t:6,a:1,note:' '},{b:2}
  ])assert.throws(()=>createEntry(state,{...base,...input},time),invalid)
  assert.equal(state.entries,9)
})

test('七类单据逐笔反向验算，转存只产生一个单号且总量不变',()=>{
  const state=book()
  for(const [t,code] of ['CG','ZC','CR','QC','XF','XS','ZY'].entries()){
    const cmd={...base,t,a:t<2?0:1,note:'示例',...(t===5?{buyer:2,total:345}:{})}
    const entry=createEntry(state,cmd,time)
    assert.equal(state.entries,t+1)
    assert.equal(entry.id,code+'240229-00'+(t+1))
    applyWeight(state.balances,entry,1)
    assert.deepEqual(state.balances,[t===1?-1000:0,t<3?1700:-300,0])
    applyWeight(state.balances,entry,-1)
    assert.deepEqual(state.balances,state.opening)
  }
})

test('销售分次收款到分，多收一分、无效时间和无效渠道不改变原单',()=>{
  const state=book()
  const entry=createEntry(state,{...base,t:5,a:1,buyer:2,total:101},time)
  const receipt={by:'示例员',time,amount:100,to:'银行转账'}
  const pay=values=>addPayment(entry,{...receipt,...values},state.directory,time)
  pay({})
  for(const item of [{amount:2},{amount:0},{amount:0.1},{amount:1,time:'2024-02-28 12:00'},
    {amount:1,to:'错误'},{amount:1,time:'2024-03-01 26:30'}])assert.throws(()=>pay(item),invalid)
  pay({amount:1,to:'现金'})
  assert.throws(()=>pay({amount:1}),invalid)
  assert.deepEqual(entry.pays.map(p=>[p.amount,p.from,p.to]),[[100,'示例丙','银行转账'],[1,'示例丙','现金']])
})

test('送审试算只读数据库，通过时才分配单号和写入账务事件',async()=>{
  const actor={id:1,username:'示例员',role:'editor',paired:true}
  const cmd={...base,action:'create',operationId:'1'.repeat(32),price:0.005,scope:{names:['示例甲','示例乙']}}
  const writes=[]
  const sql=Object.assign(async query=>{
    if(query==='SELECT * FROM company_book WHERE id=1 FOR UPDATE')return [book()]
    writes.push(query)
    return []
  },{reporting:true})
  assert.deepEqual(await execute(sql,actor,cmd,true),{revision:3,balances:[]})
  assert.equal(writes.length,0)
  const result=await execute(sql,actor,cmd)
  assert.equal(result.row.total,1)
  assert.equal(result.row.id,'CG240229-001')
  assert.deepEqual(result.before.balances,[0,700,0])
  assert.deepEqual(result.balances,[0,1700,0])
  assert.equal(result.revision,4)
  assert.deepEqual(writes.map(q=>q.match(/^(?:INSERT INTO|UPDATE) (\w+)/)[1]),['entries','company_book','ledger_events'])
})
