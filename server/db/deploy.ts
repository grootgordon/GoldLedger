import { Client } from 'pg'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { history, migration, reviewMigrations, versions } from './history.js'
import { checkReferences, schemaTables, verifyBaseline } from './verify.js'

function target(schema: string) {
  const {PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE} = process.env
  if (!PGHOST || !PGUSER || !PGDATABASE || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
      /^(pg_|information_schema$)/.test(schema) || process.env.GOLD_DATABASE_URL || process.env.PGOPTIONS)
    throw Error('请明确指定唯一数据库与业务 schema')
  const url = new URL('postgresql://localhost')
  url.username=PGUSER
  if (PGPASSWORD) url.password=PGPASSWORD
  if (PGHOST.startsWith('/')) url.searchParams.set('host',PGHOST)
  else {
    url.hostname=PGHOST
    if (url.hostname!==PGHOST.toLowerCase()) throw Error('数据库主机不明确')
  }
  url.port=PGPORT || '5432'
  url.pathname='/'+encodeURIComponent(PGDATABASE)
  url.searchParams.set('schema',schema)
  if (process.env.PGSSLMODE) url.searchParams.set('sslmode',process.env.PGSSLMODE)
  return url.href
}

async function migrate(url: string, ...args: string[]) {
  const cli=resolve('node_modules/prisma',require('prisma/package.json').bin.prisma)
  try {
    await promisify(execFile)(process.execPath,[cli,'migrate',...args],{
      timeout:20*60*1000, env:{...process.env,GOLD_MIGRATION_URL:url,CHECKPOINT_DISABLE:'1'}
    })
  } catch { throw Error('迁移命令失败，保持停写，检查迁移历史与备份') }
}

// Run the reviewed DDL in an expendable schema on this connection only.
export async function verifyInstallation(client: Client, schema: string, count: number) {
  const ref='gl_reference_'+randomBytes(10).toString('hex')
  await client.query('SAVEPOINT reference_schema')
  await client.query('CREATE SCHEMA '+ref)
  await client.query('SET LOCAL search_path TO '+ref)
  for (const name of versions.slice(0,count)) {
    const body=migration(name).match(/^BEGIN;([\s\S]+)COMMIT;\s*$/)?.[1]
    if (!body) throw Error('无法重放基准结构')
    await client.query(body)
  }
  await verifyBaseline(client,schema,ref,count)
  await client.query('ROLLBACK TO SAVEPOINT reference_schema')
}

async function lock(client: Client, count: number) {
  await client.query('LOCK TABLE '+schemaTables(count).join(',')+' IN EXCLUSIVE MODE NOWAIT')
}

// Prisma owns its migration history on a second connection. Never run an ALTER
// of a locked table here. A failed post-check requires investigation, not reset.
export async function deploy(schema: string, mode: string) {
  if (!['check','init','adopt','upgrade','recover'].includes(mode)) throw Error('未知部署操作')
  const url=target(schema)
  const client=new Client({connectionTimeoutMillis:5000,options:'-c search_path='+schema})
  await client.connect()
  let committed=false
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout='3s'")
    const [state]=(await client.query(`SELECT current_schema() AS name,
      pg_try_advisory_xact_lock(714529,hashtext($1)) AS acquired,
      to_regclass('_prisma_migrations') IS NOT NULL AS registered,
      to_regclass('operation_receipts') IS NOT NULL AS receipts,
      EXISTS(SELECT 1 FROM pg_class WHERE relnamespace=current_schema()::regnamespace) AS populated`,[schema])).rows
    if (state.name!==schema || !state.acquired) throw Error('目标不存在或有其他部署正在运行')
    await checkReferences(client,schema)
    reviewMigrations()
    if (mode==='init') {
      if (state.populated) throw Error('初始化只接受空 schema')
    } else {
      const count=state.registered ? await history(client,true) : 1
      await lock(client,count)
      if (state.receipts!==(count>=2)) throw Error('回执表与登记版本不一致')
      await verifyInstallation(client,schema,count)
      if (mode==='check') return {checked:true,version:state.registered?count:0}
      if (mode==='adopt' && !state.registered) {
        await migrate(url,'resolve','--applied',versions[0])
      } else if (!state.registered || mode==='adopt') throw Error('接管与升级模式不符')
    }
    if (mode!=='recover') await migrate(url,'deploy')
    await lock(client,versions.length)
    await history(client)
    await verifyInstallation(client,schema,versions.length)
    if (mode==='recover') {
      await client.query('DELETE FROM device_invites')
      await client.query('DELETE FROM device_sessions')
      await client.query('DELETE FROM sessions')
      await client.query("INSERT INTO security_events(action) VALUES('recover')")
    }
    await client.query('UPDATE operation_receipts SET result=NULL WHERE expires<=now() AND result IS NOT NULL')
    await client.query('COMMIT')
    committed=true
    return {checked:true,version:versions.length}
  } finally {
    try { if(!committed) await client.query('ROLLBACK') } finally { await client.end() }
  }
}

if (require.main===module) {
  deploy(process.env.GOLD_PG_SCHEMA||'',process.argv[2]||'check')
    .then(({version})=>console.log('结构和账务核查通过，迁移版本',version))
    .catch(error=>{
      console.error(error.code==='55P03'?'无法取得停写锁。请保持停服，核实是否仍有写入或数据库维护。':error.code?'数据库检查失败，保持停写':error.message)
      process.exitCode=1
    })
}
