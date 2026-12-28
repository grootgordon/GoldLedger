const {test}=require('node:test')
const assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto')
const {remoteService}=require('../src/remote.mjs')

function fixture(){
  const state={revision:1,sent:[],queries:0,found:false,stopped:false,stops:0}
  const directory={names:['本店库存'],profiles:[{type:'本店',stock:true}],links:[[]],archived:[],labels:[]}
  const saved={revision:2,balances:[1],opening:[1],directory}
  const api=remoteService('https://ledger.example.org',async (url,init)=>{
    if(url.endsWith('/summary'))return Response.json({entries:0,rows:[],before:0,revision:state.revision,receipts:true})
    if(url.includes('/operations/')){
      if(url.endsWith('/resolve')){
        assert.equal(init.method,'POST')
        assert.deepEqual(JSON.parse(init.body),{revision:1})
        state.stops++
        if(state.found)return Response.json({state:'confirmed',result:saved})
        state.stopped=true
        return Response.json({state:'cancelled'})
      }
      state.queries++
      if(state.found)return Response.json(saved)
      return new Response(null,{status:state.stopped?409:404})
    }
    if(url.endsWith('/revision'))return Response.json({revision:state.revision})
    if(!url.endsWith('/ledger'))throw Error('unexpected')
    state.sent.push(JSON.parse(init.body))
    if(state.sent.length===1)throw Error('连接中断')
    if(state.denied)return new Response(null,{status:state.denied})
    return Response.json({revision:state.revision+1,balances:[2],opening:[2],directory})
  }).session(randomBytes(32).toString('hex'))
  return {api,state,saved}
}

const edit={action:'opening',opening:[1]}
const changed={action:'opening',opening:[2]}
for(const next of [1,2,4])test('加载摘要到版本 '+next+'，未知保存仍按原标识核对，禁止更改内容重发',async()=>{
  const {api,state,saved}=fixture()
  await api.summary()
  await assert.rejects(api.submit(1,edit),/连接中断/)
  state.revision=next
  await api.summary()
  await assert.rejects(api.submit(next,changed),{unconfirmed:true})
  assert.equal(state.sent.length,1)
  state.found=true
  const result=await api.pendingResult()
  assert.deepEqual(result,saved)
  assert.equal(api.acknowledge({...result}),false)
  assert.ok(api.pending)
  assert.equal(api.acknowledge(result),true)
  assert.equal(api.pending,null)
  assert.equal(state.stops,0)
})

test('显式停止与迟到回执竞争，先提交的原单可核对，先停止时重录使用新标识',async()=>{
  for(const committed of [true,false]){
    const {api,state,saved}=fixture()
    await api.summary()
    await assert.rejects(api.submit(1,edit))
    assert.equal(api.pending.missing,true)
    state.found=committed
    const result=await api.stopPending()
    assert.equal(state.stops,1)
    assert.equal(state.sent.length,1)
    if(committed){
      assert.deepEqual(result,saved)
      assert.equal(api.acknowledge(result),true)
      assert.equal(state.stopped,false)
    }else{
      assert.equal(result,null)
      assert.equal(api.pending,null)
      await api.submit(1,changed)
      assert.notEqual(state.sent[0].operationId,state.sent[1].operationId)
    }
  }
})

test('会话失效中止全部未完成读取，旧回调不得返回原账',async()=>{
  let expired=0,finish
  const service=remoteService('https://ledger.example.org',async url=>{
    if(url.endsWith('/revision'))return new Response(null,{status:401})
    return new Promise(resolve=>{finish=()=>resolve(Response.json({revision:1}))})
  })
  const client=service.session(randomBytes(32).toString('hex'))
  client.onExpired(()=>{expired++})
  const stale=client.read()
  await assert.rejects(client.head(),{status:401})
  finish()
  await assert.rejects(stale)
  await assert.rejects(client.read(),{status:401})
  assert.equal(expired,1)
  assert.equal(client.token,'')
})

test('原请求未确认时，手动原样重试被拒绝仍保留原标识',async()=>{
  for(const denied of [400,403,409,413,422,429]){
    const {api,state,saved}=fixture()
    state.denied=denied
    await api.summary()
    await assert.rejects(api.submit(1,edit),/连接中断/)
    await assert.rejects(api.retryPending(),{status:denied,unconfirmed:true})
    assert.ok(api.pending?.missing)
    assert.equal(state.sent.length,2)
    assert.deepEqual(state.sent[0],state.sent[1])
    await assert.rejects(api.submit(1,changed),{unconfirmed:true})
    state.found=true
    assert.deepEqual(await api.pendingResult(),saved)
  }
})

test('只有同一笔原单、按整数重算的金额和正确的结存才能确认保存',async()=>{
  const cmd={action:'create',t:0,a:0,b:1,w:10125,d:'2026-01-02',price:736.125,direct:true}
  const row={id:'CG260102-001',i:0,t:cmd.t,a:0,b:1,w:cmd.w,d:cmd.d,note:'',price:cmd.price,total:745327,
    pays:[],files:[],logs:[['经办甲','2026-01-02 12:00','登记直送采购']],direct:true}
  const valid={revision:3,balances:[0,12125],row}
  for(const malformed of [
    {revision:3,balances:[]},{...valid,balances:[12125,0]},{...valid,revision:4},
    ...[{i:1},{t:1},{w:10126},{total:745326},{direct:undefined},{logs:[]},{voided:'模拟作废'}]
      .map(patch=>({...valid,row:{...row,...patch}}))
  ]){
    let reply=malformed,posts=0
    const api=remoteService('https://ledger.example.org',async url=>{
      if(url.endsWith('/summary'))return Response.json({revision:2,entries:0,rows:[],balances:[0,2000],receipts:true,before:0})
      if(url.endsWith('/ledger'))posts++
      return Response.json(reply)
    }).session(randomBytes(32).toString('hex'))
    await api.summary()
    await assert.rejects(api.submit(2,cmd),{unconfirmed:true})
    await assert.rejects(api.pendingResult(),{unconfirmed:true})
    assert.ok(api.pending)
    assert.equal(posts,1)
    reply=valid
    const result=await api.pendingResult()
    assert.deepEqual(result,valid)
    assert.equal(api.acknowledge(result),true)
    assert.equal(api.pending,null)
  }
})

test('企业版禁止回落到无回执写入，迟到或缺失的摘要不能关闭操作保护',async()=>{
  for(const strict of [true,false]){
    let mode='ok',legacy=0
    const sent=[]
    const valid={revision:1,entries:0,rows:[],before:0,receipts:true,balances:[0]}
    const api=remoteService('https://ledger.example.org',async(url,init)=>{
      if(url.endsWith('/summary')){
        if(mode==='missing')return new Response(null,{status:404})
        return Response.json({...valid,receipts:mode!=='unsupported'})
      }
      if(init.method==='GET'&&url.endsWith('/ledger')){
        legacy++
        return Response.json(valid)
      }
      if(url.includes('/operations/'))return new Response(null,{status:404})
      sent.push(JSON.parse(init.body))
      throw Error('连接中断')
    },{requireReceipts:strict}).session(randomBytes(32).toString('hex'))
    if(strict){
      await assert.rejects(api.submit(1,edit))
      assert.equal(sent.length,0)
      mode='missing'
      await assert.rejects(api.summary())
      mode='ok'
    }
    await api.summary()
    for(mode of ['missing','unsupported'])await assert.rejects(api.summary())
    assert.equal(legacy,0)
    await assert.rejects(api.submit(1,edit),{unconfirmed:true})
    assert.equal(sent.length,1)
    assert.equal(typeof sent[0].operationId,'string')
    assert.equal(sent[0].operationId.length,32)
    assert.ok(api.pending)
  }
})

test('企业账本必须收到明确的角色和授权来源，受邀设备只能以记账或只读打开',()=>{
  const {checkBook}=require('../src/enterprise/domain.mjs')
  const book={username:'示例设备',role:'legacy',paired:false,receipts:true,revision:1,
    entries:0,before:0,rows:[],opening:[],balances:[],dueIn:0,dueOut:0,unpriced:0,overpaid:0,
    directory:{names:[],profiles:[],links:[],labels:[],archived:[]}}
  assert.equal(checkBook(book),book)
  for(const role of ['viewer','editor']){
    const guest={...book,role,paired:true}
    assert.equal(checkBook(guest),guest)
  }
  for(const change of [{role:undefined},{role:'other'},{role:['editor']},{paired:undefined},
      {paired:'false'},{paired:true},{paired:true,role:'owner'},{username:'  '},
      {username:17},{receipts:'true'}]){
    assert.throws(()=>checkBook({...book,...change}))
  }
  assert.throws(()=>checkBook({...book,role:'viewer'},book),e=>e.status===401)
  const writer={...book,role:'editor',objectWrites:true,workOpen:true,postingMode:'approval'}
  assert.equal(checkBook(writer),writer)
  assert.throws(()=>checkBook({...writer,role:'viewer'},writer),e=>e.status===401)
  assert.throws(()=>checkBook({...writer,paired:true,receipts:false},writer),e=>e.status===401)
  for(const wrong of [{role:'viewer',postingMode:'direct'},{role:'legacy',postingMode:'direct'},
      {postingMode:undefined},{postingMode:''},{postingMode:null},{workOpen:null},{receipts:false}])
    assert.throws(()=>checkBook({...writer,...wrong}))
})

test('相似单只提醒，不替代重试回执，不拦截合法相同交易',()=>{
  const {entry}=require('../src/enterprise/domain.mjs')
  const directory={names:['示例库','演示公司','示例商行'],archived:[],
    profiles:[{type:'本店',stock:true},{type:'公司',stock:true},{type:'个人',stock:true}]}
  const b={role:'editor',receipts:true,directory,balances:[2000,3000,4000],entries:2,rows:[]}
  const input={card:0,party:1,source:1,weight:'1.005',price:'799',manual:false,day:'2026-01-02',note:''}
  for(const type of [0,1,2,3,4,5,6]){
    const prepare=(patch={})=>entry(b,type,{...input,note:'业务用途',...patch})
    b.rows=[]
    const expected=prepare().cmd
    assert.equal(prepare().similar,undefined)
    const prior={...expected,id:'DEMO-1'}
    b.rows=[prior,{...prior,id:'DEMO-2'}]
    const result=prepare({note:'另一笔'})
    assert.match(result.similar,/DEMO-2/)
    assert.deepEqual(result.cmd,{...expected,note:'另一笔'})
    b.rows[1].voided='测试作废'
    assert.match(prepare().similar,/DEMO-1/)
    for(const other of [{w:1006},{d:'2026-01-01'},{a:2},{b:2},{voided:'测试作废'},{t:type+1},
      ...(type===0?[{total:null},{direct:true}]:type===5?[{total:80301},{buyer:2}]:[])]){
      b.rows[0]={...prior,...other}
      assert.equal(prepare().similar,undefined)
    }
  }
})
