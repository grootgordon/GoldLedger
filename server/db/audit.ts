import { Client } from 'pg'
import { history } from './history.js'
import { checkReferences, verifyLedger } from './verify.js'

// One MVCC snapshot for the full audit. Never repair, acquire a write lock or
// change the revision. The shorter readiness check does not replace this pass.
export async function auditSnapshot(client:Client,schema:string){
  if(!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)||/^(pg_|information_schema$)/.test(schema))throw Error('业务 schema 无效')
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try{
    await client.query('SET LOCAL search_path TO "'+schema+'"')
    await client.query("SET LOCAL lock_timeout='3s'")
    await client.query("SET LOCAL statement_timeout='15min'")
    const {rows:[target]}=await client.query("SELECT current_schema() AS name,current_setting('transaction_read_only') AS mode")
    if(target.name!==schema||target.mode!=='on')throw Error('只读核查连接不符')
    const version=await history(client)
    await checkReferences(client,schema)
    const summary=await verifyLedger(client,schema,version)
    const {rows:[data]}=await client.query('SELECT count(*)::text AS files FROM originals')
    const files=Number(data.files)
    if(!Number.isSafeInteger(files))throw Error('原图数量超出范围')
    return {version,...summary,files}
  }finally{await client.query('ROLLBACK')}
}

async function main(){
  const {PGHOST,PGUSER,PGDATABASE,GOLD_PG_SCHEMA,GOLD_DATABASE_URL,PGOPTIONS}=process.env
  if(!PGHOST||!PGUSER||!PGDATABASE||!GOLD_PG_SCHEMA||GOLD_DATABASE_URL||PGOPTIONS||process.argv.length!==2)
    throw Error()
  const client=new Client({connectionTimeoutMillis:5000})
  await client.connect()
  try{
    await auditSnapshot(client,GOLD_PG_SCHEMA)
    console.log('只读核账通过，零外键，版本、业务单、结存、收付和凭证一致')
  }finally{await client.end()}
}

if(require.main===module)main().catch(()=>{
  console.error('只读核账未通过。请停止放行，核查连接、版本、账目和可信副本。')
  process.exitCode=1
})
