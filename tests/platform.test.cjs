const {test}=require('node:test')
const assert=require('node:assert/strict')
const {once}=require('node:events')
const {randomBytes}=require('node:crypto')
const {ledgerServer}=require('../server/service.mjs')
const {cloudService,credentials,generateKey}=require('../src/cloud.mjs')
async function platform(t,adminKey=randomBytes(32).toString('hex')){
  const server=ledgerServer({path:':memory:',adminKey})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>new Promise(done=>server.close(done)))
  const base='http://127.0.0.1:'+server.address().port
  const request=(path,token,body)=>fetch(base+'/api/'+path,{
    method:body?'POST':'GET',headers:token?{Authorization:'Bearer '+token}:{},body:body&&JSON.stringify(body)
  })
  const admin=(path,body)=>request('admin/'+path,adminKey,body)
  const service=cloudService(base)
  async function issue(){
    const code=generateKey(),{token}=await credentials(code)
    const response=await admin('users',{token})
    assert.equal(response.status,200)
    const {id}=await response.json()
    return {client:await service.connect(code),id,token,code}
  }
  return {base,service,issue,request,admin}
}
test('默认不开放云账户，静态文件限于公开页面和客户端资源',async t=>{
  const {base,admin,service}=await platform(t,'')
  assert.equal((await service.config()).backups,false)
  assert.equal((await admin('overview')).status,401)
  for(const path of ['/private/platform.sqlite','/server/main.mjs','/.env','/%2e%2e/package.json'])assert.equal((await fetch(base+path)).status,404)
})
test('控制台配置校验、账户权限、停用与跨账户备份隔离',async t=>{
  const {service,issue,request,admin}=await platform(t)
  const a=await issue(),b=await issue()
  assert.equal((await request('admin/overview',a.token)).status,401)
  assert.equal((await request('backups')).status,401)
  const cfg={notice:'模拟公告',quote:{cents:80856,day:'2026-02-28'}}
  assert.equal((await admin('config',cfg)).status,200)
  cfg.quote.day='2026-02-29'
  assert.equal((await admin('config',cfg)).status,400)
  assert.equal((await service.config()).quote.day,'2026-02-28')
  const bytes=randomBytes(1000)
  const {id}=await a.client.upload(bytes)
  assert.equal((await a.client.list()).owner,a.id)
  assert.deepEqual((await b.client.list()).copies,[])
  assert.equal((await request('backups/'+id,b.token)).status,404)
  await assert.rejects(b.client.download(id))
  assert.deepEqual(Buffer.from(await a.client.download(id)),bytes)
  const encrypted=await (await request('backups/'+id,a.token)).arrayBuffer()
  assert.equal(encrypted.byteLength,bytes.length+28)
  await assert.rejects((await credentials(b.code)).unseal(encrypted))
  new Uint8Array(encrypted)[20]^=1
  await assert.rejects((await credentials(a.code)).unseal(encrypted))
  await admin('status',{id:a.id,active:false})
  await assert.rejects(a.client.list())
  await assert.rejects(a.client.upload(bytes))
  await assert.rejects(a.client.download(id))
  await admin('status',{id:a.id,active:true})
  assert.deepEqual(Buffer.from(await a.client.download(id)),bytes)
})
test('每户独立保留五版，非完整请求不会挤掉既有快照',async t=>{
  const {issue,request}=await platform(t)
  const a=await issue(),b=await issue()
  const first=await b.client.upload(randomBytes(32))
  for(let i=0;i<6;i++)await a.client.upload(Uint8Array.of(i))
  assert.equal((await request('backups',a.token,{})).status,400)
  const {copies}=await a.client.list()
  assert.equal(copies.length,5)
  assert.deepEqual([...new Uint8Array(await a.client.download(copies[4].id))],[1])
  assert.equal((await b.client.list()).copies[0].id,first.id)
})
