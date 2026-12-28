// Synthetic full-read baseline. Run only against a disposable test database.
const {Client}=require('pg')
const {randomBytes}=require('node:crypto')
const assert=require('node:assert/strict')
const {postgresDatabase}=require('../server/database.mjs')
const {readPage}=require('../server/db/protocol.mts')
const {snapshot}=require('../server/ledger.mjs')
const {prismaDatabase}=require('../dist/server/db/prisma.js')

async function compare(){
  const {PGHOST,PGUSER,PGDATABASE}=process.env
  assert.ok(PGHOST&&PGUSER&&PGDATABASE,'请显式指定隔离测试库')
  const client=new Client()
  const schema='gl_bench_'+randomBytes(8).toString('hex')
  await client.connect()
  const databases=[]
  let created=false
  try{
    await client.query('CREATE SCHEMA '+schema)
    created=true
    await client.query('SET search_path TO '+schema)
    databases.push(await postgresDatabase({options:'-c search_path='+schema}))
    databases.push(await prismaDatabase({},schema))
    await client.query(`
      UPDATE company_book SET directory='{"names":["模拟甲"],"profiles":[{"type":"公司","stock":true}],"links":[[]],"labels":[],"archived":[],"log":[],"legacyBuyers":[]}',opening='[0]';
      INSERT INTO operators(username,salt,verifier,enabled) VALUES('模拟甲',decode('00','hex'),decode('00','hex'),false);`)
    for(const size of [10000,100000]){
      await client.query(`
        INSERT INTO entries SELECT i,'CR260102-'||(i+1),
          jsonb_build_object('i',i,'id','CR260102-'||(i+1),'t',2,'d','2026-01-02',
          'a',0,'b',0,'w',1,'price',null,'total',null,'note','','logs',jsonb_build_array(),
          'pays',jsonb_build_array(),'files',jsonb_build_array())
          FROM generate_series((SELECT entries FROM company_book),$1::int-1) i`,[size])
      await client.query(`INSERT INTO ledger_events(revision,operator_id,action,reference)
        SELECT seq+1,1,'create',reference FROM entries WHERE seq>=(SELECT entries FROM company_book)`)
      await client.query('UPDATE company_book SET revision=$1,entries=$1,balances=jsonb_build_array($1::int)',[size])
      for(const [index,db] of databases.entries())for(const view of ['summary','full']){
        const elapsed=[]
        let bytes=0
        for(let i=0;i<=10;i++){
          const start=performance.now()
          const result=await db.transaction(sql=>view==='summary'?
            readPage(sql,{id:1,username:'模拟甲'},'/api/ledger/summary',true):snapshot(sql,'模拟甲'))
          bytes=Buffer.byteLength(JSON.stringify(result))
          if(i)elapsed.push(performance.now()-start)
          assert.equal(result.rows.length,view==='summary'?50:size)
          assert.equal(result.rows.at(-1).i,size-1)
          assert.deepEqual(result.balances,[size])
        }
        elapsed.sort((a,b)=>a-b)
        console.log({driver:index?'prisma':'pg',view,size,bytes,samples:elapsed.length,
          meanMs:Math.round(elapsed.reduce((a,b)=>a+b,0)/elapsed.length),
          p95Ms:Math.round(elapsed[9]),p99Ms:Math.round(elapsed[9])})
      }
    }
  }finally{
    for(const db of databases)await db.close()
    if(created)await client.query('DROP SCHEMA '+schema+' CASCADE')
    await client.end()
  }
}
compare().catch(error=>{console.error('基准运行失败',error.code||error.name);process.exitCode=1})
