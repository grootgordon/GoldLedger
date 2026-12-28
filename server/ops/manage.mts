import { Client } from 'pg'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { secret } from '../http/config.mts'
import { grantExporter } from './archiver.mts'

// This entry is exclusively for an isolated Compose project. Existing shared
// databases use db:deploy and db:runtime with their own named credentials.
async function provision(){
  const cluster=await secret('/run/secrets/cluster')
  const app=await secret('/run/secrets/service')
  const deployment=await secret('/run/secrets/deployer')
  const exporter=await secret('/run/secrets/exporter')
  if(new Set([cluster,app,deployment,exporter]).size!==4)throw Error()
  const client=new Client({user:'postgres',password:cluster,connectionTimeoutMillis:5000})
  await client.connect()
  try{
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout='4s'")
    await client.query("SET LOCAL log_statement='none'")
    await client.query("SET LOCAL log_min_error_statement='panic'")
    await client.query("SET LOCAL log_parameter_max_length_on_error=0")
    await client.query("SET LOCAL password_encryption='scram-sha-256'")
    const check=await client.query(
      "SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=current_user::regrole"+
      " AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('gl_deploy','gl_runtime','gl_archive'))"+
      " AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ledger')"+
      " AND NOT EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace)")
    if(!check.rowCount)throw Error()
    for(const [role,value] of [['gl_deploy',deployment],['gl_runtime',app],['gl_archive',exporter]]){
      await client.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE '+
        'NOREPLICATION NOBYPASSRLS PASSWORD '+client.escapeLiteral(value))
    }
    await client.query('REVOKE ALL ON DATABASE goldledger, postgres, template1 FROM PUBLIC')
    await client.query('REVOKE ALL ON SCHEMA public FROM PUBLIC')
    await client.query('ALTER DATABASE goldledger OWNER TO gl_deploy')
    await client.query('GRANT CONNECT ON DATABASE goldledger TO gl_runtime,gl_archive')
    await client.query('CREATE SCHEMA ledger AUTHORIZATION gl_deploy')
    await client.query('COMMIT')
    console.log('空业务库已分配独立部署和运行身份')
  }catch(error){
    await client.query('ROLLBACK')
    throw error
  }finally{await client.end()}
}

async function main(){
  const env=process.env
  if(process.argv.length!==3||env.PGHOST!=='/var/run/postgresql'||env.PGPORT!=='5432'||
    env.PGDATABASE!=='goldledger'||env.GOLD_PG_SCHEMA!=='ledger'||env.PGPASSWORD||
    env.PGOPTIONS||env.PGSERVICE||env.GOLD_DATABASE_URL||env.GOLD_MIGRATION_URL)throw Error()
  const mode=process.argv[2]
  if(mode==='provision')return provision()
  const password=await secret('/run/secrets/deployer')
  async function run(task:string,arg?:string) {
    const {stdout}=await promisify(execFile)(process.execPath,
      ['dist/server/db/'+task+'.js',...(arg?[arg]:[])],
      {env:{...env,PGUSER:'gl_deploy',PGPASSWORD:password,GOLD_RUNTIME_ROLE:'gl_runtime',CHECKPOINT_DISABLE:'1'}})
    process.stdout.write(stdout)
  }
  async function grant(){
    await run('runtime','grant')
    const client=new Client({user:'gl_deploy',password,connectionTimeoutMillis:5000})
    await client.connect()
    try{await grantExporter(client,'ledger','gl_archive')}
    finally{await client.end()}
  }
  if(mode==='grant')return grant()
  if(mode==='audit')return run('audit')
  if(mode==='verify')return run('runtime','check')
  if(!['check','init','adopt','upgrade','recover'].includes(mode))throw Error()
  await run('deploy',mode)
  if(mode!=='check'){
    await grant()
    await run('audit')
  }
}

main().catch(()=>{
  console.error('部署步骤未完成，保留现状并检查启动次序、空库条件、迁移历史与权限')
  process.exitCode=1
})
