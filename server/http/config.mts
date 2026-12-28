import { isIPv4 } from 'node:net'
import { constants } from 'node:fs'
import { open,realpath } from 'node:fs/promises'
import { isAbsolute,sep } from 'node:path'
import type { PoolConfig } from 'pg'

type Env=Record<string,string|undefined>
export type GatewayConfig={
  bind:string,proxy:string,web:URL,admin:URL,port:number,adminPort:number,metricsKey?:string
}
function demand(ok:unknown):asserts ok {
  if(!ok)throw Error('生产环境配置不完整或不安全')
}

function port(value:string|undefined,defaultPort:number) {
  if(value===undefined)return defaultPort
  demand(/^[1-9]\d{3,4}$/.test(value)&&Number(value)>=1024&&Number(value)<=65535)
  return Number(value)
}

export function origin(value:string|undefined,local=false) {
  demand(value&&value.length<=270)
  const ready=new URL(value)
  demand(ready.origin===value&&ready.port!=='0')
  if(local&&ready.protocol==='http:')demand(ready.hostname==='127.0.0.1')
  else demand(ready.protocol==='https:')
  demand(ready.hostname.split('.').every(piece=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(piece)))
  return ready
}

export async function secret(file:string|undefined) {
  demand(file&&isAbsolute(file))
  const base=await realpath('.')
  const real=await realpath(file)
  demand(!real.startsWith(base+sep))
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const info=await handle.stat()
    demand(info.isFile()&&info.size>=32&&info.size<=256)
    // Read-only orchestrator secret mounts and owner-only files are supported.
    demand((info.mode&0o077)===0||((info.mode&0o222)===0&&real.startsWith('/run/secrets/')))
    const value=(await handle.readFile('utf8')).replace(/\r?\n$/,'')
    demand(/^[a-zA-Z0-9_-]{32,128}$/.test(value)&&new Set(value).size>=10)
    return value
  }finally{await handle.close()}
}

export async function productionConfig(env:Env) {
  for(const key of ['GOLD_ADMIN_KEY','GOLD_DATABASE_URL','GOLD_MIGRATION_URL','DATABASE_URL',
    'PGOPTIONS','PGSERVICE','PGSERVICEFILE','PGPASSFILE','PGPASSWORD','PGSSLMODE','PGSSLROOTCERT',
    'PGSSLCERT','PGSSLKEY','PGHOSTADDR','NODE_DEBUG','DEBUG','PRISMA_LOG_QUERIES'])
    demand(!env[key])
  demand(env.NODE_TLS_REJECT_UNAUTHORIZED!=='0')
  const bind=env.GOLD_BIND??'127.0.0.1',proxy=env.GOLD_TRUSTED_PROXY??'127.0.0.1'
  demand(isIPv4(proxy))
  if(bind==='0.0.0.0')demand(/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(proxy))
  else demand(bind==='127.0.0.1'&&proxy==='127.0.0.1')
  const publicPort=port(env.PORT,8787),adminPort=port(env.GOLD_ADMIN_PORT,8788)
  const web=origin(env.GOLD_PUBLIC_ORIGIN)
  const admin=origin(env.GOLD_ADMIN_ORIGIN??('http://127.0.0.1:'+adminPort),true)
  demand(publicPort!==adminPort&&web.origin!==admin.origin&&web.host!==admin.host)
  if(admin.protocol==='http:'&&bind==='127.0.0.1')demand(admin.port===String(adminPort))
  const {PGDATABASE:database,PGHOST:host,PGUSER:user,GOLD_PG_SCHEMA:schema}=env
  demand(database&&host&&user&&schema)
  demand([database,user,schema].every(n=>/^[a-z_][a-z0-9_]{0,62}$/.test(n)&&!n.startsWith('pg_')))
  demand(user!=='postgres'&&database!=='postgres'&&!['public','information_schema'].includes(schema))
  const adminKey=await secret(env.GOLD_ADMIN_FILE)
  const password=await secret(env.GOLD_PG_PASSWORD_FILE)
  const metricsKey=env.GOLD_METRICS_FILE?await secret(env.GOLD_METRICS_FILE):undefined
  demand(adminKey!==password&&adminKey!==metricsKey&&password!==metricsKey)
  let ssl:PoolConfig['ssl']=false
  if(!isAbsolute(host)&&host!=='127.0.0.1'){
    demand(/^[A-Za-z0-9.-]+$/.test(host)&&env.GOLD_PG_CA_FILE&&isAbsolute(env.GOLD_PG_CA_FILE))
    const file=await open(env.GOLD_PG_CA_FILE,'r')
    try{ssl={ca:await file.readFile('utf8'),rejectUnauthorized:true}}
    finally{await file.close()}
  }
  const pool:PoolConfig={host,database,user,password,port:port(env.PGPORT,5432),ssl,max:10,
    connectionTimeoutMillis:3000, idleTimeoutMillis:30000, application_name:'goldledger-service',
    statement_timeout:12000,lock_timeout:4000,idle_in_transaction_session_timeout:20000}
  const gateway:GatewayConfig={bind,proxy,web,admin,port:publicPort,adminPort,metricsKey}
  return {gateway,pool,adminKey,schema}
}
