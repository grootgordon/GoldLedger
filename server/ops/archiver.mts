import {Client} from 'pg'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {pipeline} from 'node:stream/promises'
import {Readable,type Writable} from 'node:stream'
import {history,versions} from '../db/history.js'
import {checkReferences,schemaTables,verifyLedger} from '../db/verify.js'

const keys:Record<string,string>={
  _prisma_migrations:'id',operators:'id',sessions:'digest',company_book:'id',entries:'seq',
  ledger_events:'revision',originals:'asset',operation_receipts:'operation_id',
  operator_access:'operator_id',device_sessions:'id',device_invites:'digest',security_events:'id',
  cancelled_operations:'operation_id',entry_facts:'seq',payment_facts:'seq,line',
  ledger_totals:'id',original_checks:'asset',daily_facts:'day COLLATE "C",kind',entry_terms:'seq',
  posting_policies:'operator_id',posting_documents:'id',posting_events:'id'
}
const tables=Object.keys(keys).sort()
const identity=['operators','device_sessions','security_events','posting_documents','posting_events']
const name=/^[a-z_][a-z_0-9]{0,62}$/
export function safe(value:unknown):asserts value {
  if(!value)throw Error('归档核对未通过')
}
function identifier(s:string){
  safe(name.test(s)&&!s.startsWith('pg_')&&!['public','information_schema','postgres'].includes(s))
  return '"'+s+'"'
}

export async function grantExporter(db:Client,schema:string,role:string) {
  const ns=identifier(schema),user=identifier(role)
  await db.query('BEGIN')
  try{
    await db.query('SET LOCAL search_path TO '+ns)
    await checkReferences(db,schema)
    await history(db)
    const check=await db.query('SELECT 1 WHERE current_user<>$1 AND current_schema()=$2',[role,schema])
    safe(check.rowCount)
    await principal(db,role,schema)
    await db.query('GRANT USAGE ON SCHEMA '+ns+' TO '+user)
    for(const table of tables)await db.query('GRANT SELECT ON TABLE '+ns+'."'+table+'" TO '+user)
    for(const table of identity)await db.query('GRANT SELECT ON SEQUENCE '+ns+'."'+table+'_id_seq" TO '+user)
    await exporter(db,role,schema)
    await db.query('COMMIT')
  }catch(error){
    await db.query('ROLLBACK')
    throw error
  }
}

async function principal(db:Client,role:string,schema:string){
  identifier(role)
  identifier(schema)
  const check=await db.query(
    "SELECT 1 FROM pg_roles r WHERE r.rolname=$1 AND r.rolcanlogin AND NOT"+
    " (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls OR"+
    " EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) OR"+
    " has_database_privilege(r.oid,current_database(),'CREATE,TEMP') OR"+
    " EXISTS(SELECT 1 FROM pg_namespace n WHERE has_schema_privilege(r.oid,n.oid,'CREATE')) OR"+
    " EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace=$2::regnamespace AND c.relowner=r.oid))",
    [role,schema])
  safe(check.rowCount===1)
}

async function exporter(db:Client,role:string,schema:string){
  await principal(db,role,schema)
  const check=await db.query(
    "SELECT c.relname FROM pg_class c WHERE c.relnamespace=$2::regnamespace AND ("+
    " (c.relkind IN ('r','p','v','m','f') AND (NOT has_table_privilege($1::name,c.oid,'SELECT') OR"+
    " has_table_privilege($1::name,c.oid,'INSERT,UPDATE,DELETE,REFERENCES,TRUNCATE,TRIGGER,SELECT WITH GRANT OPTION') OR"+
    " has_any_column_privilege($1::name,c.oid,'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION'))) OR"+
    " (c.relkind='S' AND (NOT has_sequence_privilege($1::name,c.oid,'SELECT') OR"+
    " has_sequence_privilege($1::name,c.oid,'UPDATE,USAGE,SELECT WITH GRANT OPTION')))) LIMIT 1",
    [role,schema])
  safe(!check.rowCount)
}

function ordered(column:string) {
  return ['asset','id_text','operation_id'].includes(column)?column.replace('id_text','id')+' COLLATE "C"':column
}

// Stable logical digest over ordered rows, including the Prisma migration
// records, revocation state, accounts, history and attachments. Hash image
// bytes in PostgreSQL instead of converting a large bytea to a JSON string.
async function fingerprint(db:Client,schema:string){
  const ns=identifier(schema)
  const hash=createHash('sha256')
  for(const table of tables){
    const order=ordered(table==='_prisma_migrations'?'id_text':keys[table])
    const projection=table==='originals'?'asset,seq,mime,sha256(payload) AS digest':'*'
    hash.update(table+'\n')
    await db.query('DECLARE archive_rows NO SCROLL CURSOR FOR SELECT '+
      "sha256(convert_to(row_to_json(f)::text,'UTF8')) AS digest FROM (SELECT "+
      projection+' FROM '+ns+'."'+table+'" ORDER BY '+order+') f')
    try{
      for(;;){
        const page=await db.query('FETCH FORWARD 1024 FROM archive_rows')
        for(const row of page.rows)hash.update(row.digest)
        if(page.rows.length<1024)break
      }
    }finally{await db.query('CLOSE archive_rows')}
  }
  return hash.digest('hex')
}

async function begin(db:Client,schema:string){
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  await db.query('SET LOCAL search_path TO '+identifier(schema))
  await db.query("SET LOCAL statement_timeout='20min'")
  await db.query("SET LOCAL idle_in_transaction_session_timeout='40min'")
  await db.query("SET LOCAL lock_timeout='5s'")
  await db.query("SET LOCAL TIME ZONE 'UTC'")
  await db.query("SET LOCAL DateStyle='ISO, YMD'")
  await db.query("SET LOCAL bytea_output='hex'")
  const check=await db.query("SELECT 1 WHERE current_schema()=$1 AND current_setting('transaction_read_only')='on'"+
    " AND pg_try_advisory_xact_lock(714529,hashtext($1::text))",[schema])
  safe(check.rowCount===1)
}

async function manifest(db:Client,schema:string) {
  await checkReferences(db,schema)
  const version=await history(db)
  safe([...schemaTables(version),'_prisma_migrations'].sort().join()===tables.join())
  const present=await db.query(
    "SELECT relname FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind IN ('r','f','p','m','v')"+
    ' ORDER BY relname COLLATE "C"',[schema])
  safe(present.rows.map(r=>r.relname).join()===tables.join())
  const invalid=await db.query(
    "SELECT 1 FROM pg_class c WHERE c.relnamespace=$1::regnamespace AND ("+
    " c.relkind NOT IN ('r','i','S') OR c.relrowsecurity OR c.relhasrules OR c.relhastriggers OR"+
    " c.relpersistence<>'p' OR c.relispartition OR c.relkind='S' AND c.relname<>ALL($2::text[]))"+
    " UNION ALL SELECT 1 FROM pg_proc WHERE pronamespace=$1::regnamespace LIMIT 1",
    [schema,identity.map(t=>t+'_id_seq')])
  safe(!invalid.rowCount)
  const state=await verifyLedger(db,schema,version)
  const [{files}]=(await db.query('SELECT count(*)::text AS files FROM originals')).rows
  const digest=await fingerprint(db,schema)
  return {format:1,schema,version,...state,files:Number(files),digest}
}

type Metadata=Awaited<ReturnType<typeof manifest>>&{created:string}
type Settings={schema:string,user:string,database:string,password:string,host:string,port:string}
function pgEnvironment(s:Settings) {
  return {PATH:process.env.PATH,PGHOST:s.host,PGPORT:s.port,PGUSER:s.user,PGDATABASE:s.database,
    PGPASSWORD:s.password,PGAPPNAME:'goldledger-archive',PGCONNECT_TIMEOUT:'6',LC_ALL:'C'}
}
async function run(s:Settings,program:'pg_dump'|'pg_restore',args:string[],io:Readable|Writable){
  const proc=spawn(program,args,{env:pgEnvironment(s),stdio:['pipe','pipe','pipe']})
  proc.stderr.resume()
  const done=once(proc,'close').then(([status])=>safe(status===0))
  const timeout=setTimeout(()=>proc.kill('SIGTERM'),40*60*1000)
  let flow
  if(program==='pg_dump'){
    proc.stdin.end()
    flow=pipeline(proc.stdout,io as Writable,{end:false})
  }else{
    proc.stdout.resume()
    flow=pipeline(io as Readable,proc.stdin)
  }
  try{await Promise.all([done,flow])}
  catch(error){
    proc.kill('SIGTERM')
    await Promise.allSettled([flow,done])
    throw error
  }finally{clearTimeout(timeout)}
}

export async function dump(s:Settings,out:Writable){
  const db=new Client({...s,port:Number(s.port),connectionTimeoutMillis:5000})
  await db.connect()
  try{
    await begin(db,s.schema)
    await exporter(db,s.user,s.schema)
    const [{snapshot,created}]=(await db.query('SELECT pg_export_snapshot() AS snapshot,transaction_timestamp() AS created')).rows
    safe(/^[0-9A-Fa-f-]+$/.test(snapshot))
    const info={...await manifest(db,s.schema),created:created.toISOString()}
    await new Promise<void>((resolve,reject)=>{
      out.write(JSON.stringify(info)+'\n',error=>error?reject(error):resolve())
    })
    // pg_dump uses the exact same MVCC snapshot as the digest and full audit.
    // Explicit table selection leaves schema creation to the receiving host.
    const list=tables.flatMap(t=>['--table',identifier(s.schema)+'."'+t+'"'])
    await run(s,'pg_dump',['--format=custom','--no-owner','--no-privileges','--no-comments',
      '--no-security-labels','--no-tablespaces','--no-publications','--no-subscriptions','--no-blobs',
      '--no-password','--strict-names','--lock-wait-timeout=5s','--snapshot='+snapshot,...list],out)
  }finally{
    try{await db.query('ROLLBACK')}finally{await db.end()}
  }
}

async function readMeta(source:Readable) {
  let prefix=Buffer.alloc(0)
  const chunks=source.iterator({destroyOnReturn:false})
  for await(const chunk of chunks){
    const data=Buffer.from(chunk)
    const pos=data.indexOf(10)
    prefix=Buffer.concat([prefix,pos<0?data:data.subarray(0,pos)])
    safe(prefix.length<=2048)
    if(pos<0)continue
    const info=JSON.parse(prefix.toString('utf8')) as Metadata
    safe(info&&info.format===1&&info.version===versions.length&&name.test(info.schema)&&
      [info.revision,info.entries,info.files].every(n=>Number.isSafeInteger(n)&&n>=0)&&
      typeof info.digest==='string'&&/^[0-9a-f]{64}$/.test(info.digest)&&
      new Date(info.created).toISOString()===info.created)
    source.unshift(data.subarray(pos+1))
    return info
  }
  throw Error('缺少归档信息')
}

export async function restore(s:Settings,input:Readable) {
  const info=await readMeta(input)
  safe(info.schema===s.schema)
  const db=new Client({...s,port:Number(s.port),connectionTimeoutMillis:5000})
  await db.connect()
  try{
    // No overwrite, clean, or concurrent use. The receiver must be a separate
    // blank owner-controlled schema in a dedicated database with no live app.
    const checked=await db.query(
      "SELECT 1 FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner"+
      " WHERE n.nspname=$1 AND r.rolname=current_user AND NOT r.rolsuper"+
      " AND NOT has_schema_privilege('public',n.oid,'CREATE')"+
      " AND NOT EXISTS(SELECT 1 FROM pg_class WHERE relnamespace=n.oid)"+
      " AND NOT EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace=n.oid)"+
      " AND NOT EXISTS(SELECT 1 FROM pg_type WHERE typnamespace=n.oid)"+
      " AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid())"+
      " AND pg_try_advisory_lock(714529,hashtext($1::text))",[s.schema])
    safe(checked.rowCount===1)
    await run(s,'pg_restore',['--dbname',s.database,'--single-transaction','--exit-on-error',
      '--no-owner','--no-privileges','--no-security-labels','--no-tablespaces','--no-password'],input)
    // pg_restore bulk-loads into a verified empty target. Finish maintenance
    // before the read-only audit and the separate NOWAIT cutover. A worker
    // servicing these fresh inserts can otherwise race that cutover.
    const targets=tables.map(t=>identifier(s.schema)+'.'+identifier(t)).join(',')
    await db.query("SET lock_timeout='5s'")
    await db.query("SET statement_timeout='20min'")
    await db.query('VACUUM (ANALYZE, TRUNCATE FALSE) '+targets)
    await begin(db,s.schema)
    try{
      const found=await manifest(db,s.schema)
      for(const key of Object.keys(found) as (keyof typeof found)[])safe(info[key]===found[key])
      for(const table of identity){
        const ns=identifier(s.schema)
        const invalid=await db.query('SELECT 1 FROM '+ns+'."'+table+'_id_seq" s WHERE '+
          '(SELECT max(id) FROM '+ns+'."'+table+'")>=s.last_value+CASE WHEN s.is_called THEN 1 ELSE 0 END')
        safe(!invalid.rowCount)
      }
    }finally{await db.query('ROLLBACK')}
  }finally{await db.end()}
}
