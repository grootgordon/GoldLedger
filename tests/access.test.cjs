const {test}=require('node:test')
const assert=require('node:assert/strict')
const {tenant,id,day,proof}=require('./tenant.cjs')
const pg={skip:!process.env.GOLD_PG_TEST}

test('受邀设备一次换领、同权限续期、按设备撤销和授权事件隔离',pg,async t=>{
  const {api,manage,login,account,send,admin,restart}=await tenant(t)
  const owner=await account()
  const a=owner.token
  await api('invitations',a,{username:'设备甲',role:'owner'},400)
  const request={username:'设备甲',role:'editor'}
  const ticket=await api('invitations',a,request)
  assert.ok(/^\d{10}$/.test(ticket.code))
  assert.ok(new Date(ticket.expires)>new Date())
  assert.ok((await admin.query('SELECT octet_length(digest) AS size FROM device_invites')).rows[0].size===32)
  const replies=await Promise.all(['Android','iOS'].map(device=>send('join',null,{code:ticket.code,device})))
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,401])
  const {token:b}=await replies.find(r=>r.ok).json()
  await api('join',null,{code:ticket.code},401)
  assert.equal((await api('ledger/summary',b)).role,'editor')
  assert.equal((await api('ledger/summary',b)).paired,true)
  await api('invitations',b,{username:'不可创建'},403)
  await api('admin/audit',b,undefined,401)
  await api('password',b,{password:id(),nextPassword:id()},403)
  await api('invitations',a,request,409)
  await api('invitations',a,{...request,role:'viewer',renew:true},409)
  await api('invitations',a,{username:owner.username,role:'editor',renew:true},409)
  const renew={...request,renew:true}
  const cancelled=await api('invitations',a,renew)
  await api('invitations/cancel',a,{code:cancelled.code})
  await api('join',null,{code:cancelled.code},401)
  const expired=await api('invitations',a,renew)
  await admin.query("UPDATE device_invites SET expires=now()-interval '1 minute'")
  await api('join',null,{code:expired.code},401)
  const renewal=await api('invitations',a,renew)
  await restart()
  await api('revision',b)
  const {token:c}=await api('join',null,{code:renewal.code,device:'Windows'})
  await api('revision',b,undefined,401)
  assert.equal((await api('devices',c)).devices.length,1)
  const other=await account('管理乙','owner')
  const owner2=await login(owner.username,owner.password,'macOS')
  const {devices}=await api('devices',a)
  assert.equal(devices.length,4)
  const mine=devices.find(d=>d.current)
  const windows=devices.find(d=>d.device==='Windows')
  const mac=devices.find(d=>d.device==='macOS')
  const otherOwner=devices.find(d=>d.username===other.username)
  assert.deepEqual(Object.keys(mine).sort(),['created','current','device','expires','id','role','username'])
  await api('devices/revoke',a,{id:mine.id},404)
  await api('devices/revoke',a,{id:otherOwner.id},403)
  await api('devices/revoke',c,{id:mine.id},403)
  await api('devices/revoke',a,{id:windows.id})
  await api('devices/revoke',a,{id:mac.id})
  await api('ledger',c,undefined,401)
  await api('revision',owner2,undefined,401)
  await api('revision',a)
  const history=await manage('audit')
  for(const name of ['invite.editor','join','revoke','cancel','login']){
    assert.ok(history.events.some(x=>x.action===name))
  }
  for(const event of history.events){
    assert.deepEqual(Object.keys(event).sort(),['action','actor','id','recorded','subject'])
  }
  await api('logout',a,{})
  await api('revision',a,undefined,401)
  await api('logout',a,{})
  await api('revision',other.token)
})

test('记账只能追加零期初档案，读者无原图与写入权限，降权撤销在途写入',pg,async t=>{
  const lab=await tenant(t)
  const {api,save,manage,account,grant,setup,admin}=lab
  const owner=await account()
  const a=owner.token,b=await grant(a,'设备甲','editor'),c=await grant(a,'设备乙')
  const book=await setup(a)
  assert.equal((await api('ledger/summary',c)).role,'viewer')
  const buy={action:'create',t:0,a:1,b:0,d:day,w:10125,price:736.125}
  await save(c,2,buy,403)
  await save(b,2,{action:'opening',opening:[0,0]},403)
  const next=structuredClone(book)
  next.names.push('模拟乙')
  next.profiles.push({type:'个人',stock:true})
  next.links.push([])
  const append={action:'directory',directory:next,opening:[2000,0,0]}
  await save(b,2,{...append,opening:[2000,0,1]},403)
  await save(b,2,{...append,directory:{...next,archived:[1]}},403)
  await save(b,2,{...append,directory:{...next,names:['替换旧名称',...next.names.slice(1)]}},403)
  await save(b,2,append)
  const operationId=id()
  const result=await save(b,3,{...buy,operationId})
  assert.equal(result.row.total,745327)
  const reference=result.row.id
  await save(b,4,{action:'void',reference,reason:'模拟作废'},403)
  const file=(await save(b,4,{action:'attach',reference,payment:-1,files:[proof]})).row.files[0]
  assert.deepEqual((await api('originals/'+file.asset,b)).bytes,proof.bytes)
  await api('originals/'+file.asset,c,undefined,403)
  await api('operations/'+operationId,c,undefined,403)
  await api('operations/'+operationId,a,undefined,404)
  assert.equal((await api('operations/'+operationId,b)).row.id,reference)
  const {users}=await manage('operators')
  const actor=users.find(u=>u.username==='设备甲')
  const route=require('../server/online.mjs').onlineRoutes(lab.db(),lab.adminKey)
  await assert.rejects(route({method:'POST',url:'/api/ledger',headers:{authorization:'Bearer '+b}},async()=>{
    await manage('role',{id:actor.id,role:'viewer'})
    return {...buy,operationId:id(),revision:5}
  }),{status:401})
  await api('ledger/summary',b,undefined,401)
  await api('originals/'+file.asset,b,undefined,401)
  await api('operations/'+operationId,b,undefined,401)
  await manage('role',{id:actor.id,role:'owner'},400)
  await manage('reset',{id:actor.id,password:id()},403)
  const d=await grant(a,actor.username,'viewer',true)
  await api('operations/'+operationId,d,undefined,403)
  await save(d,5,buy,403)
  assert.equal((await api('revision',a)).revision,5)
  await save(a,5,{action:'void',reference,reason:'重复登记'})
  assert.equal((await api('originals/'+file.asset,a)).bytes,proof.bytes)
  assert.equal((await admin.query('SELECT 1 FROM ledger_events')).rowCount,6)
  assert.equal((await admin.query('SELECT 1 FROM operation_receipts')).rowCount,6)
  assert.equal((await admin.query('SELECT 1 FROM entries')).rowCount,1)
})

test('变更口令和停用会使全部旧登录与未使用加入码失效，失败操作回滚',pg,async t=>{
  const {api,manage,login,account,admin}=await tenant(t)
  const {token,username,password,operator}=await account()
  const other=await login(username,password,'iOS')
  const nextPassword=id()
  const before=await api('invitations',token,{username:'模拟设备'})
  await api('password',token,{password:id(),nextPassword},403)
  await api('revision',token)
  await api('password',token,{password,nextPassword})
  await api('login',null,{username,password},401)
  await api('join',null,{code:before.code},401)
  for(const expired of [other,token])await api('revision',expired,undefined,401)
  const after=await login(username,nextPassword)
  const replacement=id()
  await manage('reset',{id:operator,password:replacement})
  await api('revision',after,undefined,401)
  const fresh=await login(username,replacement)
  const invite=await api('invitations',fresh,{username:'待授权'})
  await admin.query("ALTER TABLE security_events ADD CONSTRAINT test_failure CHECK(action<>'disable')")
  await manage('access',{id:operator,enabled:false},500)
  await api('revision',fresh)
  await admin.query('ALTER TABLE security_events DROP CONSTRAINT test_failure')
  await manage('access',{id:operator,enabled:false})
  await api('revision',fresh,undefined,401)
  await api('join',null,{code:invite.code},401)
  await manage('access',{id:operator,enabled:true})
  await api('revision',fresh,undefined,401)
  assert.equal((await admin.query('SELECT 1 FROM sessions')).rowCount,0)
  assert.equal((await admin.query('SELECT 1 FROM device_sessions')).rowCount,0)
  assert.equal((await admin.query('SELECT 1 FROM device_invites')).rowCount,0)
})

test('响应丢失后按同一 ID 核实或永久停止，竞争、回滚和重启不重复记账',pg,async t=>{
  const lab=await tenant(t)
  const {api,save,admin,account,grant,setup,send,restart}=lab
  const a=(await account()).token
  const b=await grant(a,'记账甲','editor')
  const c=await grant(a,'查账乙')
  await setup(a)
  const cmd={operationId:id(),action:'create',d:day,t:2,a:0,b:0,w:100}
  const path='operations/'+cmd.operationId
  const stop=path+'/resolve'
  await api(path,a,undefined,404)
  await api(stop,a,{revision:3},409)
  await api(stop,c,{revision:2},403)
  await admin.query('ALTER TABLE cancelled_operations ADD CONSTRAINT test_failure CHECK(false)')
  await api(stop,a,{revision:2},500)
  await admin.query('ALTER TABLE cancelled_operations DROP CONSTRAINT test_failure')
  await api(path,a,undefined,404)
  // Abort while the POST body is still being received. The original write must
  // check the permanent mark in the transaction, not only at authorization.
  const route=require('../server/online.mjs').onlineRoutes(lab.db(),lab.adminKey)
  await assert.rejects(route({method:'POST',url:'/api/ledger',headers:{authorization:'Bearer '+a}},async()=>{
    assert.deepEqual(await api(stop,a,{revision:2}),{state:'cancelled'})
    return {...cmd,revision:2}
  }),{status:409})
  await restart()
  assert.deepEqual(await api(stop,a,{revision:2}),{state:'cancelled'})
  await api(path,a,undefined,409)
  await api(path,b,undefined,404)
  await api(stop,b,{revision:2},404)
  await save(a,2,cmd,409)
  await save(b,2,cmd,404)
  assert.equal((await api('revision',a)).revision,2)
  const ok={...cmd,operationId:id()}
  const known=await save(a,2,ok)
  const check='operations/'+ok.operationId+'/resolve'
  assert.deepEqual(await api(check,a,{revision:2}),{state:'confirmed',result:known})
  await api(check,b,{revision:2},404)
  await api(check,a,{revision:1},409)
  let revision=3
  for(let i=0;i<10;i++){
    const op={...cmd,operationId:id(),revision}
    const [saved,resolved]=await Promise.all([
      send('ledger',a,op),api('operations/'+op.operationId+'/resolve',a,{revision})
    ])
    if(saved.ok){
      assert.equal(resolved.state,'confirmed')
      assert.deepEqual(resolved.result,await saved.json())
      revision++
    }else{
      assert.equal(saved.status,409)
      assert.equal(resolved.state,'cancelled')
    }
  }
  assert.equal((await api('revision',a)).revision,revision)
  assert.equal((await admin.query('SELECT * FROM entries')).rowCount,revision-2)
  assert.equal((await admin.query('SELECT * FROM cancelled_operations c JOIN operation_receipts r USING(operation_id)')).rowCount,0)
})

test('采购转账账户说明只给管理账本的成员，写入、原回执、重放、分页和全量一致',pg,async t=>{
  const {account,grant,setup,save,api,admin}=await tenant(t)
  const owner=(await account()).token
  await setup(owner)
  const editor=await grant(owner,'设备记账','editor')
  const reader=await grant(owner,'设备查账')
  const reference=(await save(editor,2,{action:'create',t:0,a:1,b:0,d:day,w:3000,price:123.5})).row.id
  const accounts={from:'模拟付款账户甲',to:'模拟收款账户乙'}
  const payment={by:'经办甲',amount:1800,time:day+' 10:00',...accounts}
  const hidden=value=>{
    const data=JSON.stringify(value)
    assert.ok(!data.includes(accounts.from)&&!data.includes(accounts.to))
    const record=(value.result?.row||value.row||value.rows[0]).pays[0]
    assert.equal(record.amount,payment.amount)
    assert.ok(!Object.hasOwn(record,'from')&&!Object.hasOwn(record,'to'))
  }
  const pay={operationId:id(),action:'payment',reference,payment}
  hidden(await save(editor,3,pay))
  hidden(await api('operations/'+pay.operationId,editor))
  hidden(await api('operations/'+pay.operationId+'/resolve',editor,{revision:3}))
  hidden(await save(editor,3,pay))
  const attachment={action:'attach',operationId:id(),reference,payment:0,files:[proof]}
  hidden(await save(editor,4,attachment))
  hidden(await save(editor,4,attachment))
  hidden(await save(editor,5,{action:'payment',reference,payment:{by:'经办乙',amount:200,time:payment.time,method:'现金'}}))
  for(const token of [editor,reader]){
    for(const path of ['ledger','ledger/summary','ledger/page/6/1/1','ledger/entry/6/0']){
      hidden(await api(path,token))
    }
    const values=await api('search',token,{revision:6})
    hidden(values)
    assert.equal(values.rows[0].pays[1].method,'现金')
  }
  const row=(await api('ledger/entry/6/0',owner)).row
  assert.equal(row.pays[0].from,accounts.from)
  assert.equal(row.pays[0].to,accounts.to)
  const {rows}=await admin.query('SELECT result FROM operation_receipts WHERE operation_id=$1',[pay.operationId])
  assert.equal(rows[0].result.row.pays[0].to,accounts.to)
})

test('同一往返的保存和版本增量，回执保持独立，角色过滤、旧端与撤销一致',pg,async t=>{
  const {account,grant,setup,save,api,admin,origin,restart}=await tenant(t)
  const owner=(await account()).token
  const reader=await grant(owner,'增量查看')
  const editor=await grant(owner,'增量记账','editor')
  const call=async(token,path,headers,body,status=200)=>{
    const response=await fetch(origin()+'/api/'+path,{method:body?'POST':'GET',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...headers},
      body:body&&JSON.stringify(body),redirect:'error'})
    assert.equal(response.status,status)
    if(response.ok)return response.json()
    await response.body?.cancel()
  }
  const since=(token,value,status)=>call(token,'revision',{'GoldLedger-Revision':String(value)},null,status)
  const submit=(token,command,status)=>call(token,'ledger',{'GoldLedger-Return':'summary'},command,status)
  assert.deepEqual(await since(reader,0),{revision:0})
  for(const bad of [-1,'0.1','1, 2','01','2147483648'])await since(reader,bad,400)
  await since(reader,1,409)
  await setup(owner)
  const buy={action:'create',operationId:id(),revision:2,t:0,a:1,b:0,d:day,w:2014,price:712}
  const initial=await submit(owner,buy)
  assert.deepEqual(initial.summary,await api('ledger/summary',owner))
  assert.deepEqual(initial.summary.balances,initial.balances)
  const reference=initial.row.id
  const payment={from:'示例说明甲',to:'示例说明乙',by:'甲',amount:710,time:day+' 11:00'}
  const command={action:'payment',operationId:id(),revision:3,reference,payment}
  await submit(reader,command,403)
  const {summary,...receipt}=await submit(editor,command)
  assert.deepEqual(receipt.row,summary.rows[0])
  assert.deepEqual(summary,await api('ledger/summary',editor))
  assert.deepEqual(await api('revision',editor),{revision:4})
  for(const who of [reader,editor,owner]){
    const updated=await since(who,2)
    assert.deepEqual(updated,await api('ledger/summary',who))
    assert.equal(updated.rows[0].pays[0].from,who===owner?payment.from:undefined)
    assert.equal(updated.rows[0].pays[0].to,who===owner?payment.to:undefined)
    assert.deepEqual(await since(who,4),{revision:4})
  }
  const saved=await admin.query('SELECT result FROM operation_receipts WHERE operation_id=$1',[command.operationId])
  assert.ok(!Object.hasOwn(saved.rows[0].result,'summary'))
  assert.equal(saved.rows[0].result.row.pays[0].from,payment.from)
  const evidence={action:'attach',operationId:id(),revision:4,reference,payment:0,files:[proof]}
  const {summary:proofSummary,...proofReceipt}=await submit(editor,evidence)
  assert.deepEqual(proofSummary,await api('ledger/summary',editor))
  assert.deepEqual(await submit(editor,evidence),proofReceipt)
  await restart()
  assert.deepEqual(await api('operations/'+command.operationId,editor),receipt)
  assert.deepEqual(await submit(editor,command),receipt)
  assert.deepEqual(await save(editor,3,command),receipt)
  await submit(editor,{...command,payment:{...payment,amount:712}},409)
  assert.equal((await since(reader,0)).revision,5)
  await api('logout',reader,{})
  await since(reader,5,401)
  await since(reader,0,401)
  await api('logout',editor,{})
  await submit(editor,command,401)
})
