import {Client} from 'pg'
import {history,reviewMigrations} from './history.js'
import {checkReferences,schemaTables} from './verify.js'
import {verifyInstallation} from './deploy.js'

const valid=(value:unknown):value is string=>typeof value==='string'&&
  /^[a-z_][a-z0-9_]{0,62}$/.test(value)&&!value.startsWith('pg_')&&
  !['public','postgres','template0','template1','information_schema'].includes(value)

function ensure(value:unknown):asserts value{
  if(!value)throw Error('不满足隔离接管条件')
}

async function ownership(db:Client,schema:string,tables:string[]){
  const info=await db.query(`SELECT c.relname,c.relkind,
    c.relowner=current_user::regrole AND c.relpersistence='p'
    AND NOT EXISTS(SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee<>c.relowner)
    AND NOT EXISTS(SELECT 1 FROM pg_attribute f,LATERAL aclexplode(f.attacl) a
      WHERE f.attrelid=c.oid AND a.grantee<>c.relowner) AS owned
    FROM pg_class c WHERE c.relnamespace=$1::regnamespace AND c.relname=ANY($2::text[])`,[schema,tables])
  ensure(info.rowCount===tables.length&&info.rows.every(r=>r.owned&&r.relkind==='r'))
}

async function sequences(db:Client,schema:string,tables:string[]) {
  for(const table of ['operators','security_events','device_sessions','posting_documents','posting_events']){
    if(!tables.includes(table))continue
    const seq=table+'_id_seq'
    const result=await db.query(`SELECT 1 FROM pg_class c JOIN pg_sequence q ON q.seqrelid=c.oid
      WHERE c.relnamespace=$1::regnamespace AND c.relname=$2 AND c.relowner=current_user::regrole
        AND NOT EXISTS(SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee<>c.relowner)
        AND c.oid=pg_get_serial_sequence($3,'id')::regclass AND q.seqincrement=1 AND NOT q.seqcycle`,
      [schema,seq,'"'+schema+'".'+table])
    ensure(result.rowCount===1)
    const next=await db.query(`SELECT 1 FROM "${schema}".${seq} s WHERE
      coalesce((SELECT max(id) FROM "${schema}".${table}),0)<s.last_value+CASE WHEN s.is_called THEN 1 ELSE 0 END`)
    ensure(next.rowCount===1)
  }
}

// Use only on an independently restored, owner-only database. The dry run
// exercises all of the same locks, DDL and data checks, then rolls back.
async function isolate(){
  const env=process.env,mode=process.argv[2]??'check'
  const {PGHOST:host,PGUSER:user,PGDATABASE:database,GOLD_PG_SCHEMA:schema}=env
  ensure(process.argv.length<=3&&(mode==='check'||mode==='move'))
  ensure(valid(user)&&valid(database)&&valid(schema)&&database===env.GOLD_RESTORE_TARGET)
  ensure(host&&(host.startsWith('/')||host==='127.0.0.1')&&env.PGPORT&&/^\d{1,5}$/.test(env.PGPORT)&&
    Number(env.PGPORT)>0&&Number(env.PGPORT)<=65535)
  for(const key of ['GOLD_DATABASE_URL','GOLD_MIGRATION_URL','PGOPTIONS','PGSERVICE','PGHOSTADDR','PGSSLMODE'])
    ensure(!env[key])
  reviewMigrations()
  const db=new Client({host,user,database,port:Number(env.PGPORT),options:'-c search_path=pg_catalog',connectionTimeoutMillis:5000})
  await db.connect()
  try{
    await db.query('BEGIN')
    await db.query("SET LOCAL lock_timeout='3s'")
    await db.query("SET LOCAL statement_timeout='20min'")
    const result=await db.query(`SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba
      WHERE d.datname=current_database() AND d.datname=$1 AND r.rolname=current_user
        AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$2)
        AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid())
        AND NOT has_schema_privilege('public','public','CREATE')
        AND pg_try_advisory_xact_lock(714529,hashtext('public'))
        AND pg_try_advisory_xact_lock(714529,hashtext($2::text))`,[database,schema])
    ensure(result.rowCount===1)
    await db.query('SET LOCAL search_path TO public')
    const registered=(await db.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS ok")).rows[0].ok
    if(registered)await db.query('LOCK TABLE public._prisma_migrations IN ACCESS EXCLUSIVE MODE NOWAIT')
    const version=registered?await history(db,true):1
    const tables=schemaTables(version)
    if(registered)tables.push('_prisma_migrations')
    await db.query('LOCK TABLE '+tables.map(name=>'public."'+name+'"').join(',')+' IN ACCESS EXCLUSIVE MODE NOWAIT')
    await ownership(db,'public',tables)
    await sequences(db,'public',tables)
    await verifyInstallation(db,'public',version)
    await db.query('CREATE SCHEMA "'+schema+'"')
    for(const table of tables)await db.query('ALTER TABLE public."'+table+'" SET SCHEMA "'+schema+'"')
    await db.query('SET LOCAL search_path TO "'+schema+'"')
    ensure((await db.query('SELECT current_schema() AS name')).rows[0].name===schema)
    await checkReferences(db,'public')
    if(registered)ensure(await history(db,true)===version)
    await ownership(db,schema,tables)
    await sequences(db,schema,tables)
    await verifyInstallation(db,schema,version)
    await db.query(mode==='move'?'COMMIT':'ROLLBACK')
    console.log(mode==='move'?'隔离副本已迁出，继续停服核对':'隔离迁出检查通过，事务已回滚',
      registered?'下一步执行 upgrade':'下一步执行 adopt')
  }catch(error){
    await db.query('ROLLBACK')
    throw error
  }finally{await db.end()}
}

if(require.main===module)isolate().catch(()=>{
  console.error('隔离迁出未完成，请保持停服，核对独立恢复库、部署身份、授权、序列、历史与原单。')
  process.exitCode=1
})
