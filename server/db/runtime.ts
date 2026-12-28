import { Client } from 'pg'
import { history } from './history.js'
import { checkReferences } from './verify.js'

// PostgreSQL also requires UPDATE on at least one column of a locked table.
// sessions.expires is the sole column granted to support FOR SHARE / FOR UPDATE.
// No business endpoint offers a way to extend the expiry.
type Rule = { insert?:boolean, remove?:boolean, update?:string[], read?:string[] }
const allowed: Record<string, Rule> = {
  _prisma_migrations: {read:['migration_name','checksum','finished_at','rolled_back_at']},
  operators: {insert:true,update:['salt','verifier','enabled']},
  sessions: {insert:true,remove:true,update:['expires']},
  company_book: {update:['revision','entries','directory','opening','balances']},
  entries: {insert:true,update:['document']},
  originals: {insert:true},
  original_checks: {insert:true},
  ledger_events: {insert:true},
  operation_receipts: {insert:true},
  operator_access: {insert:true,update:['role']},
  device_sessions: {insert:true,remove:true},
  device_invites: {insert:true,remove:true},
  security_events: {insert:true},
  cancelled_operations: {insert:true},
  entry_facts: {insert:true,update:['paid','voided']},
  payment_facts: {insert:true},
  ledger_totals: {update:['revision','entries','due_in','due_out','overpaid','unpriced']},
  posting_policies: {insert:true,update:['mode']},
  posting_documents: {insert:true,update:['state','revision','reference']},
  posting_events: {insert:true},
  entry_terms: {insert:true},
  daily_facts: {insert:true,update:['valid_count','void_count','unpriced','weight','amount','settled']},
}
const identifier=(value:string)=>{
  if(!/^[a-z_][a-z0-9_]{0,62}$/.test(value)||/^(pg_|public$|information_schema$)/.test(value))
    throw Error('请指定独立的业务 schema 和运行角色')
  return '"'+value+'"'
}

async function principal(client:Client,role:string,schema:string){
  identifier(role)
  identifier(schema)
  const {rowCount}=await client.query(
    `SELECT 1 FROM pg_roles r WHERE r.rolname=$1 AND r.rolcanlogin AND NOT
      (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls OR
       EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) OR
       has_database_privilege(r.oid,current_database(),'CREATE') OR
       has_database_privilege(r.oid,current_database(),'TEMP') OR
       EXISTS(SELECT 1 FROM pg_namespace n WHERE has_schema_privilege(r.oid,n.oid,'CREATE')) OR
       EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace=$2::regnamespace AND c.relowner=r.oid))`,[role,schema])
  if(rowCount!==1)throw Error('运行身份须独立，禁止高权限、角色继承、创建对象和临时表')
}

export async function verifyRuntime(client:Client,role:string,schema:string) {
  await principal(client,role,schema)
  const tables=await client.query(`
    SELECT c.relname,
      has_schema_privilege($1::name,c.relnamespace,'USAGE') AS usable,
      has_table_privilege($1::name,c.oid,'DELETE') AS removable,
      has_table_privilege($1::name,c.oid,'TRUNCATE,TRIGGER,REFERENCES') AS extended,
      has_table_privilege($1::name,c.oid,'SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,
        UPDATE WITH GRANT OPTION,DELETE WITH GRANT OPTION') AS passable,
      a.attname,has_column_privilege($1::name,c.oid,a.attnum,'SELECT') AS readable,
      has_column_privilege($1::name,c.oid,a.attnum,'INSERT') AS writable,
      has_column_privilege($1::name,c.oid,a.attnum,'UPDATE') AS editable,
      has_column_privilege($1::name,c.oid,a.attnum,'SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,
        UPDATE WITH GRANT OPTION') AS transferable
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace=$2::regnamespace AND c.relkind IN ('r','p','v','m','f')
      AND NOT a.attisdropped AND a.attnum>0`,[role,schema])
  const observed=new Set<string>()
  for(const column of tables.rows){
    const rule=Object.hasOwn(allowed,column.relname)?allowed[column.relname]:undefined
    const expectedRead=!!rule&&(!rule.read||rule.read.includes(column.attname))
    if(!column.usable||column.extended||column.passable||column.transferable||
        column.removable!==!!rule?.remove||column.readable!==expectedRead||
        column.writable!==!!rule?.insert||column.editable!==!!rule?.update?.includes(column.attname))
      throw Error('运行权限与清单不一致')
    observed.add(column.relname)
  }
  if(Object.keys(allowed).some(t=>!observed.has(t)))throw Error('缺少运行表')
}

// Adds only the grants declared above. Never silently revoke existing privileges
// or change ownership on a customer database. Roll back on any mismatch.
export async function grantRuntime(client:Client,role:string,schema:string){
  const agent=identifier(role),ns=identifier(schema)
  await client.query('BEGIN')
  try{
    await client.query('SET LOCAL search_path TO '+ns)
    await client.query("SET LOCAL lock_timeout='3s'")
    const {rows:[data]}=await client.query('SELECT current_user AS owner,current_schema() AS active')
    if(data.owner===role||data.active!==schema)throw Error('运行身份和部署身份必须分开')
    await principal(client,role,schema)
    await checkReferences(client,schema)
    await history(client)
    await client.query('GRANT USAGE ON SCHEMA '+ns+' TO '+agent)
    for (const [name,rule] of Object.entries(allowed)){
      const rights=[rule.read?'SELECT ('+rule.read.join(',')+')':'SELECT']
      if(rule.insert)rights.push('INSERT')
      if(rule.remove)rights.push('DELETE')
      if(rule.update)rights.push('UPDATE ('+rule.update.join(',')+')')
      await client.query('GRANT '+rights.join(',')+' ON TABLE '+ns+'."'+name+'" TO '+agent)
    }
    await verifyRuntime(client,role,schema)
    await client.query('COMMIT')
  }catch(error){
    await client.query('ROLLBACK')
    throw error
  }
}

async function main(){
  const {PGHOST,PGUSER,PGDATABASE,PGOPTIONS,GOLD_PG_SCHEMA,GOLD_RUNTIME_ROLE,GOLD_DATABASE_URL}=process.env
  if(!PGHOST||!PGUSER||!PGDATABASE||!GOLD_PG_SCHEMA||!GOLD_RUNTIME_ROLE||PGOPTIONS||GOLD_DATABASE_URL||
      process.argv.length!==3||!['check','grant'].includes(process.argv[2]))throw Error()
  const client=new Client({connectionTimeoutMillis:5000})
  await client.connect()
  try{
    const action=process.argv[2]==='grant'?grantRuntime:verifyRuntime
    await action(client,GOLD_RUNTIME_ROLE,GOLD_PG_SCHEMA)
    console.log('受限运行身份与权限清单一致')
  }finally{await client.end()}
}

if(require.main===module)main().catch(()=>{
  console.error('运行授权检查失败。请核对独立角色、目标数据库与权限清单。')
  process.exitCode=1
})
