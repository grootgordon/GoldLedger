// Synthetic pre-receipt history. Write to the disposable ledger fixture only.
// All mutations measured after seeding go through the public HTTP protocol.
const assert=require('node:assert/strict')
const {cluster,deployTarget,runtimeTarget}=require('./cluster.cjs')
const {config,production,send}=require('./http-fixture.cjs')
const {openPilot}=require('../dist/server/db/pilot.js')
const {auditSnapshot}=require('../dist/server/db/audit.js')
const {migration}=require('../dist/server/db/history.js')
const {onlineRoutes}=require('../server/online.mjs')
const {id}=require('./tenant.cjs')
const {Agent}=require('node:http')
const {statfs}=require('node:fs/promises')
const round=n=>Math.round(n*10)/10
const phase=(name,info)=>console.log(JSON.stringify({phase:name,...info}))

async function populate(target,owner,entries) {
  const db=target.manager
  assert.match(target.database,/^gl_new_[0-9a-f]{20}$/)
  assert.equal((await db.query('SELECT entries FROM company_book')).rows[0].entries,0)
  assert.ok(Number.isInteger(entries)&&entries>0&&entries<=1000000)
  const {bsize,bavail}=await statfs('.')
  assert.ok(bsize*bavail>750*1024*1024+entries*1800,'测试空间不足')
  await db.query('BEGIN')
  try{
    const [{revision:start}]=(await db.query('SELECT revision FROM company_book FOR UPDATE')).rows
    for(let offset=0;offset<entries;offset+=10000){
      await db.query(
        "INSERT INTO entry_facts(seq,reference,kind,source,destination,buyer,day,note,weight,total,paid,voided)"+
        " SELECT i,(ARRAY['CG','ZC','CR','QC','XF','XS','ZY'])[k+1]||to_char(d,'YYMMDD')||'-'||"+
        " CASE WHEN i<999 THEN lpad((i+1)::text,3,'0') ELSE (i+1)::text END,k,"+
        " CASE WHEN k=0 THEN i%11+1 WHEN k=1 THEN (card+1)%12 ELSE card END,"+
        " card,CASE WHEN k=5 THEN (i+5)%11+1 END,to_char(d,'YYYY-MM-DD'),"+
        " CASE WHEN i=11 THEN '特定样本' WHEN k=6 THEN '登记自用' ELSE '合成单据 '||(i%275)::text END,"+
        " (i*7)%15100+1,money,CASE WHEN money IS NOT NULL AND i%3=0 THEN money*45/100 ELSE 0 END,i%97=0"+
        " FROM (SELECT *,CASE WHEN k=5 OR (k=0 AND i%45<>0) THEN 10000+i%90000 END AS money"+
        " FROM (SELECT i,(ARRAY[0,1,2,3,4,5,6,0,2,5])[i%10+1] AS k,"+
        " (i*37/19)%12 AS card,date '2025-01-01'+(365*i/$3::int) AS d"+
        " FROM generate_series($1::int,$2::int-1) i) g) k", [offset,Math.min(offset+10000,entries),entries])
    }
    await db.query('INSERT INTO payment_facts(seq,line,day,amount) SELECT seq,0,day,paid FROM entry_facts WHERE paid>0')
    const params=[owner.username,owner.operator]
    await db.query(
      "INSERT INTO entries SELECT seq,reference,jsonb_build_object("+
      " 'i',seq,'id',reference,'a',source,'b',destination,'t',kind,'d',day,'w',weight,'note',note,"+
      " 'price',NULL,'total',total,'files','[]'::jsonb,'pays',CASE WHEN paid=0 THEN '[]'::jsonb ELSE"+
      " jsonb_build_array(jsonb_build_object('amount',paid,'time',day||' 12:00','by','经办甲','files','[]'::jsonb)"+
      " || CASE WHEN kind=0 THEN jsonb_build_object('from','现金','method','现金','to','供应'||source)"+
      " ELSE jsonb_build_object('from','供应'||buyer,'to','现金') END) END,'logs',"+
      " CASE WHEN voided THEN jsonb_build_array(jsonb_build_array($1::text,day||' 14:00','作废单据 · 模拟误记')) ELSE '[]'::jsonb END"+
      " ||CASE WHEN paid>0 THEN jsonb_build_array(jsonb_build_array($1::text,day||' 12:00','登记第 1 笔收付')) ELSE '[]'::jsonb END"+
      " ||jsonb_build_array(jsonb_build_array($1::text,day||' 11:00','登记合成业务')))"+
      " ||CASE WHEN voided THEN jsonb_build_object('voided','模拟误记') ELSE '{}'::jsonb END"+
      " ||CASE WHEN buyer IS NOT NULL THEN jsonb_build_object('buyer',buyer) ELSE '{}'::jsonb END"+
      " FROM entry_facts ORDER BY seq",[params[0]])
    await db.query(
      "INSERT INTO ledger_events(revision,operator_id,action,reference)"+
      " SELECT $1::int+row_number() OVER(ORDER BY seq,n),$2::int,action,reference"+
      " FROM entry_facts CROSS JOIN LATERAL (VALUES (1,'create',true),(2,'payment',paid>0),(3,'void',voided))"+
      " events(n,action,enabled) WHERE enabled ORDER BY seq,n",[start,params[1]])
    await db.query(
      "UPDATE company_book SET revision=(SELECT max(revision) FROM ledger_events),entries=$1,"+
      " balances=(SELECT jsonb_agg(amount ORDER BY card) FROM ("+
      " SELECT card,sum(qty) AS amount FROM ("+
      " SELECT destination AS card,CASE WHEN kind>=3 THEN -weight ELSE weight END AS qty FROM entry_facts WHERE NOT voided"+
      " UNION ALL SELECT source,-weight FROM entry_facts WHERE kind=1 AND NOT voided"+
      " UNION ALL SELECT i,(opening->>i)::bigint FROM generate_series(0,11) i) d GROUP BY card) amounts) WHERE id=1",[entries])
    await db.query(
      "UPDATE ledger_totals SET revision=(SELECT revision FROM company_book),entries=$1,"+
      " (due_in,due_out,overpaid,unpriced)=(SELECT coalesce(sum(greatest(total-paid,0)) FILTER(WHERE kind=5),0),"+
      " coalesce(sum(greatest(total-paid,0)) FILTER(WHERE kind=0),0),0,count(*) FILTER(WHERE kind=0 AND total IS NULL)"+
      " FROM entry_facts WHERE NOT voided) WHERE id=1",[entries])
    // Use the same reviewed projection backfill as a nonempty upgrade.
    // The independent read-only audit below verifies every projected row.
    const backfill=migration('0007_reporting').match(/^INSERT INTO (?:daily_facts|entry_terms)\b[^;]+;/gm)
    assert.equal(backfill.length,3)
    for(const query of backfill)await db.query(query)
    await db.query('COMMIT')
  }catch(error){await db.query('ROLLBACK');throw error}
  for(const table of ['entries','ledger_events','entry_facts','payment_facts','operation_receipts','daily_facts','entry_terms'])
    await db.query('VACUUM ANALYZE '+table)
}

async function load(t,entries,users){
  const boot=performance.now()
  const lab=await cluster(t),target=await lab.fresh()
  await deployTarget(target,'init')
  await runtimeTarget(target,'grant')
  const {env,admin,metrics}=await config(t,target)
  const actors=[]
  const db=await openPilot(target.service,target.schema,true)
  try{
    const routes=onlineRoutes(db,admin)
    const post=(url,token,body)=>routes({method:'POST',url:'/api/'+url,headers:token?{authorization:'Bearer '+token}:{}},
      async()=>body)
    for(let i=0;i<users;i++){
      const username='模拟成员'+(i+1),password=id()
      const {id:operator}=await post('admin/operators',admin,{username,password,role:i?'editor':'owner'})
      const {token}=await post('login',null,{username,password,device:['Windows','Android','iOS','macOS','Web'][i%5]})
      actors.push({username,operator,token,password})
    }
    const directory={names:[],profiles:[],links:[],labels:[],archived:[]},opening=[]
    for(let i=0;i<12;i++){
      directory.names.push(i?'供应'+i:'库存')
      directory.profiles.push({type:i?'公司':'本店',stock:true})
      directory.links.push([])
      opening.push(i?0:900000)
      await post('ledger',actors[0].token,{action:'directory',operationId:id(),revision:i,directory,opening})
    }
  }finally{await db.close()}
  phase('logins',{users,setupMs:round(performance.now()-boot)})
  const dataStart=performance.now()
  await populate(target,actors[0],entries)
  const [{bytes}]=(await target.manager.query(
    "SELECT pg_database_size(current_database())::text AS bytes")).rows
  phase('data',{entries,seedMs:round(performance.now()-dataStart),databaseMiB:round(Number(bytes)/1024/1024)})
  async function audit(){
    const start=performance.now()
    const checked=await auditSnapshot(target.manager,target.schema)
    phase('audit',{...checked,ms:round(performance.now()-start)})
    return checked
  }
  await audit()
  const agents=actors.map(()=>new Agent({keepAlive:true,maxSockets:4}))
  const start=performance.now()
  const service=await production(env)
  const request=(index,path,body,options={})=>send(env,'/api/'+path,{token:actors[index].token,
    body,client:'192.0.2.'+(index+1),agent:agents[index],timeout:30000,...options})
  const control=()=>send(env,'/metrics',{admin:true,token:metrics})
  const stop=async()=>{
    for(const a of agents)a.destroy()
    await service.stop()
  }
  try{
    const initial=await request(0,'ledger/summary')
    assert.equal(initial.status,200)
    const summary=JSON.parse(initial.bytes)
    assert.equal(summary.entries,entries)
    assert.equal(summary.rows.length,Math.min(entries,50))
    phase('cold',{startToSummaryMs:round(performance.now()-start),bytes:initial.bytes.length})
    return {lab,target,actors,env,request,control,stop,summary,audit}
  }catch(error){await stop();throw error}
}

module.exports={load,populate,round,phase}
