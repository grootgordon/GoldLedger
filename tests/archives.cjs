const {test}=require('node:test')
const assert=require('node:assert/strict')
const {Readable,PassThrough,Writable}=require('node:stream')
const {dump,restore,grantExporter}=require('../dist/server/ops/archiver.mjs')
const {data,apiFor,settings}=require('./archive-fixture.cjs')
const {deployTarget,runtimeTarget}=require('./cluster.cjs')
const {proof,id}=require('./tenant.cjs')
const {openPilot}=require('../dist/server/db/pilot.js')

test('独立只读角色转储与核账读取同一快照，期间的下一笔单不混入，空库恢复后复核原件和旧凭据',async t=>{
  const source=await data(t)
  let bytes
  try{
    const {lab,reader,source:book,dumpSettings:s}=source
    const client=await lab.connect({...reader,database:book.database})
    for(const sql of ['UPDATE ledger.entries SET seq=seq WHERE false',
      'DELETE FROM ledger.security_events WHERE false','CREATE TEMP TABLE empty(id int)',
      'UPDATE ledger.operation_receipts SET result=NULL WHERE false',
      'CREATE TABLE ledger.test(id int)'])await assert.rejects(client.query(sql),{code:'42501'})
    await lab.disconnect(client)
    await assert.rejects(grantExporter(book.manager,book.schema,book.credentials.user))
    await assert.rejects(dump(settings(book),new PassThrough()))
    await book.manager.query('GRANT INSERT ON ledger.entries TO '+reader.user)
    await assert.rejects(dump(s,new PassThrough()))
    await book.manager.query('REVOKE INSERT ON ledger.entries FROM '+reader.user)
    const parts=[]
    let revision
    const output=new Writable({write(part,encoding,done){
      parts.push(part)
      // The snapshot has been exported. Delay the first write callback so
      // that pg_dump starts only after the new business entry has committed.
      if(parts.length===1)source.save().then(result=>{revision=result.revision;done()},done)
      else done()
    }})
    await dump(s,output)
    output.end()
    assert.equal(revision,8)
    bytes=Buffer.concat(parts)
    const marker=bytes.indexOf(10)
    const header=JSON.parse(bytes.subarray(0,marker))
    assert.deepEqual([header.format,header.revision,header.entries,header.files],[1,7,2,1])
    assert.ok(bytes.subarray(marker+1,marker+6).equals(Buffer.from('PGDMP')))
    const target=await source.blank()
    const feed=()=>Readable.from([bytes.subarray(0,4),bytes.subarray(4,21),bytes.subarray(21)])
    await restore(settings(target),feed())
    await assert.rejects(restore(settings(target),feed()))
    await assert.rejects(restore(settings(book),feed()))
    // Restoring with many inserts must not leave stale planner statistics
    // or suppress the immediate exclusion of a live writer during cutover.
    const operator=await lab.connect(target.credentials)
    try{
      const stats=await operator.query(`
        SELECT tablename FROM pg_stats WHERE schemaname='ledger'
        AND (tablename,attname) IN (('entries','seq'),('ledger_events','revision'),('posting_documents','id'))`)
      assert.deepEqual(stats.rows.map(r=>r.tablename).sort(),['entries','ledger_events','posting_documents'])
      const controls=async()=> (await operator.query(`
        SELECT (SELECT count(*)::int FROM ledger.security_events WHERE action='recover') AS events,
          (SELECT count(*)::int FROM ledger.sessions) AS sessions,
          (SELECT count(*)::int FROM ledger.device_sessions) AS devices,
          (SELECT count(*)::int FROM ledger.device_invites) AS invites`)).rows[0]
      const prior=await controls()
      assert.ok(prior.events===0&&prior.sessions>=2&&prior.invites===1)
      await operator.query('BEGIN')
      try{
        await operator.query('UPDATE ledger.company_book SET revision=revision WHERE id=1')
        await assert.rejects(deployTarget(target,'recover'),/隔离调用未成功/)
      }finally{await operator.query('ROLLBACK')}
      assert.deepEqual(await controls(),prior)
    }finally{await lab.disconnect(operator)}
    await deployTarget(target,'check')
    await deployTarget(target,'recover')
    await runtimeTarget(target,'grant')
    const db=await openPilot(target.service,target.schema,true)
    try{
      const api=apiFor(db,source.key)
      await assert.rejects(api('revision',source.token),{status:401})
      await assert.rejects(api('join',null,{code:source.code,device:'Windows'}),{status:401})
      const {token}=await api('login',null,source.credentials)
      assert.deepEqual(await api('ledger',token),source.before)
      assert.deepEqual(await api('operations/'+source.operationId,token),source.attached)
      await assert.rejects(api('operations/'+source.stopped,token),{status:409})
      assert.equal((await api('originals/'+source.asset,token)).bytes,proof.bytes)
      await assert.rejects(api('workflow',source.writer),{status:401})
      const writer=(await api('login',null,source.worker)).token
      const list=await api('workflow',writer)
      assert.equal(list.mode,'approval')
      assert.equal(list.items.length,1)
      assert.equal(list.items[0].number,source.submitted.ticket.number)
      assert.deepEqual(await api('ledger',writer,source.order),source.submitted)
      assert.equal((await api('ledger/summary',token)).revision,7)
      const action={operationId:id(),action:'approve',number:source.submitted.ticket.number}
      await api('workflow',token,action)
      await api('workflow',token,action)
      const approved=await api('ledger',writer,source.order)
      assert.equal(approved.revision,8)
      assert.equal(approved.row.w,111)
      assert.equal(approved.ticket.state,'approved')
      const next=await api('ledger',writer,{...source.order,operationId:id()})
      assert.ok(next.ticket.number>source.submitted.ticket.number)
      await deployTarget(target,'check')
    }finally{await db.close()}
    const partial=await source.blank()
    await assert.rejects(restore(settings(partial),Readable.from([bytes.subarray(0,marker+420)])))
    const p=await lab.connect(partial.credentials)
    assert.equal((await p.query("SELECT count(*)::int AS n FROM pg_class WHERE relnamespace='ledger'::regnamespace")).rows[0].n,0)
  }finally{await source.close()}
})
