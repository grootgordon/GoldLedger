const {test}=require('node:test')
const assert=require('node:assert/strict')
const sharp=require('sharp')
const {tenant,id,day,proof}=require('./tenant.cjs')
const {verifyProofs,limitLargeBodies}=require('../server/db/proofs.mts')

function picture(mime,payload){
  return {...proof,bytes:'data:image/'+mime+';base64,'+payload.toString('base64')}
}
function generate(format,width=12,height=8){
  return sharp({create:{width,height,channels:3,background:'#00695C'}}).toFormat(format).toBuffer()
}

test('附件仅接收可解码的静态图，拒绝假类型、截断、伪造尺寸和非规范编码',async()=>{
  const png=await generate('png'),jpeg=await generate('jpeg'),webp=await generate('webp')
  const files=[picture('png',png),picture('jpeg',jpeg),picture('webp',webp)]
  const originals=await verifyProofs(files)
  for(const [i,bytes] of [png,jpeg,webp].entries())assert.deepEqual(originals[i].payload,bytes)
  const huge=Buffer.from(png)
  huge.writeUInt32BE(8000,16);huge.writeUInt32BE(8000,20)
  const wrongBody=Buffer.from(png)
  wrongBody[wrongBody.length-20]^=0x40
  const brokenJpeg=Buffer.concat([jpeg.subarray(0,80),jpeg.subarray(-2)])
  const animation=Buffer.from(png)
  animation.write('acTL',12)
  const long=await generate('png',8193,1)
  for(const invalid of [picture('png',png.subarray(0,8)),picture('jpeg',png),picture('png',long),
    picture('jpeg',brokenJpeg),picture('png',wrongBody),picture('webp',webp.subarray(0,-1)),
    picture('png',animation),picture('png',huge),picture('svg+xml',png),picture('png',Buffer.concat([png,Buffer.alloc(10)])),
    {...proof,bytes:proof.bytes+' '},{...proof,bytes:'data:image/png;base64,'+'a'.repeat(14000001)}]){
    await assert.rejects(verifyProofs([invalid]),{status:422})
  }
  await assert.rejects(verifyProofs(Array(10).fill(proof)),{status:422})
  await assert.rejects(verifyProofs([]),{status:422})
  files[0].bytes='data:image/png;base64,AAAA'
  await assert.rejects(verifyProofs(files),{status:422})
})

test('大请求并发有上限，异常退出后可恢复，不阻塞普通查账',async()=>{
  let first
  const blocked=new Promise(resolve=>{first=resolve})
  const call=limitLargeBodies(async(req,read)=>read())
  const upload={method:'POST',url:'/api/ledger',headers:{}}
  const a=call(upload,async()=>{await blocked;throw Error('取消')})
  const b=call(upload,()=>blocked)
  await assert.rejects(call(upload,()=>blocked),{status:429})
  assert.equal(await call({method:'GET',url:'/api/revision',headers:{}},async()=>42),42)
  first('已完成')
  await assert.rejects(a,/取消/)
  assert.equal(await b,'已完成')
  assert.equal(await call(upload,async()=>43),43)
})

test('补图解码后才进入账务事务，一张损坏不落库，作废与重启后仍可得到原字节',{skip:!process.env.GOLD_PG_TEST},async t=>{
  const {api,save,account,setup,admin,restart}=await tenant(t)
  const a=(await account()).token
  await setup(a)
  const {row}=await save(a,2,{action:'create',t:2,d:day,a:0,b:0,w:1})
  const files=await Promise.all(['png','jpeg','webp'].map(async f=>picture(f,await generate(f))))
  const command={action:'attach',operationId:id(),reference:row.id,payment:-1,files}
  await save(a,3,{...command,files:[files[0],picture('jpeg',Buffer.of(255,216,255,217))]},422)
  assert.equal((await admin.query('SELECT * FROM originals')).rowCount,0)
  assert.equal((await api('revision',a)).revision,3)
  const saved=await save(a,3,command)
  await save(a,4,{action:'void',reference:row.id,reason:'模拟作废'})
  await restart()
  assert.deepEqual(await save(a,3,command),saved)
  assert.equal((await admin.query('SELECT * FROM originals')).rowCount,3)
  for(const [i,file] of saved.row.files.entries()){
    const original=await api('originals/'+file.asset,a)
    assert.equal(original.bytes,files[i].bytes)
  }
  assert.equal((await api('revision',a)).revision,5)
})

test('相同长度原图内容变化必须拦截，校验基准写入失败须回滚整笔',{skip:!process.env.GOLD_PG_TEST},async t=>{
  const {admin,api,send,save,setup,account,grant}=await tenant(t)
  const owner=(await account()).token
  const reader=await grant(owner,'查账设备','viewer')
  await setup(owner)
  const {row}=await save(owner,2,{action:'create',t:2,d:day,a:0,b:0,w:1})
  const cmd={action:'attach',reference:row.id,payment:-1,files:[proof]}
  const saved=await save(owner,3,cmd)
  const asset=saved.row.files[0].asset
  const path='originals/'+asset
  const raw=Buffer.from(proof.bytes.split(',')[1],'base64')
  // Flip a byte without changing the encoded length or the row metadata.
  await admin.query('UPDATE originals SET payload=set_byte(payload,23,42) WHERE asset=$1',[asset])
  await api(path,owner,undefined,500)
  await api(path+'/bytes',owner,undefined,500)
  await admin.query('UPDATE originals SET payload=$1 WHERE asset=$2',[raw,asset])
  await api(path,reader,undefined,403)
  await api(path+'/bytes',reader,undefined,403)
  await api(path+'/bytes',null,undefined,401)
  const binary=await send(path+'/bytes',owner)
  assert.equal(binary.status,200)
  assert.equal(binary.headers.get('content-type'),'image/png')
  assert.equal(binary.headers.get('cache-control'),'no-store')
  assert.equal(binary.headers.get('x-content-type-options'),'nosniff')
  assert.equal(Number(binary.headers.get('content-length')),raw.length)
  assert.ok(Buffer.from(await binary.arrayBuffer()).equals(raw))
  const file=await admin.query('SELECT * FROM original_checks WHERE asset=$1',[asset])
  assert.equal(file.rows[0].size,raw.length)
  assert.ok(file.rows[0].digest.equals(require('node:crypto').createHash('sha256').update(raw).digest()))
  await admin.query('ALTER TABLE original_checks ADD CONSTRAINT test_failure CHECK(false) NOT VALID')
  await save(owner,4,cmd,500)
  assert.equal((await api('revision',owner)).revision,4)
  assert.equal((await admin.query('SELECT 1 FROM originals')).rowCount,1)
  assert.equal((await admin.query('SELECT 1 FROM operation_receipts')).rowCount,4)
  await admin.query('DELETE FROM original_checks')
  await api(path,owner,undefined,500)
})
