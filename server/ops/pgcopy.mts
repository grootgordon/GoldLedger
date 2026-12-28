import {Client} from 'pg'
import {isAbsolute} from 'node:path'
import {secret} from '../http/config.mts'
import {safe,dump,restore,grantExporter} from './archiver.mts'

async function copy() {
  const mode=process.argv[2],env=process.env
  const {PGHOST:host,PGDATABASE:database,PGUSER:user,PGPORT:port='5432',GOLD_PG_SCHEMA:schema}=env
  safe(process.argv.length===3&&['grant','dump','restore'].includes(mode))
  safe(host&&(isAbsolute(host)||host==='127.0.0.1')&&user&&database&&schema)
  safe([user,database,schema].every(value=>/^[a-z_][a-z0-9_]{0,62}$/.test(value)&&
    !value.startsWith('pg_')&&!['public','postgres','information_schema'].includes(value)))
  safe(/^\d+$/.test(port)&&Number(port)>0&&Number(port)<65536)
  safe(!env.PGPASSWORD&&!env.PGOPTIONS&&!env.PGSERVICE&&!env.GOLD_DATABASE_URL&&!env.GOLD_MIGRATION_URL&&
    !env.PGHOSTADDR&&!env.PGSSLMODE&&!env.NODE_DEBUG&&!env.DEBUG)
  const password=await secret(env.GOLD_PG_PASSWORD_FILE)
  const settings={host,port,user,database,schema,password}
  if(mode==='grant'){
    const target=env.GOLD_ARCHIVE_ROLE
    safe(target)
    const client=new Client({...settings,port:Number(port),connectionTimeoutMillis:5000})
    await client.connect()
    try{await grantExporter(client,schema,target)}
    finally{await client.end()}
    console.log('只读归档身份已核对')
    return
  }
  safe(env.GOLD_ARCHIVE_PIPE==='1')
  if(mode==='dump'){
    safe(!process.stdout.isTTY)
    return dump(settings,process.stdout)
  }
  safe(!process.stdin.isTTY&&env.GOLD_RESTORE_TARGET===database)
  await restore(settings,process.stdin)
}

process.stdout.on('error',()=>{process.exitCode=1})
copy().catch(()=>{
  console.error('隔离转储或恢复未完成，请检查归档、角色、连接、版本和接收库')
  process.exitCode=1
})
