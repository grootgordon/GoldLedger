import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {validateBook,partSize} from '../src/portable.mjs'

process.umask(0o077)
const args=process.argv.slice(2)
const live=args.includes('--production')||process.env.NODE_ENV==='production'||
  process.env.GOLD_RUNTIME==='production'||!!process.env.GOLD_PUBLIC_ORIGIN
if(live){
  if(args.length!==3||!['--production','--online','--prisma'].every(flag=>args.includes(flag))){
    console.error('生产服务请使用 npm run start:production')
    process.exitCode=1
  }else{
    try{
      const {startProduction}=await import('../dist/server/http/start.mjs')
      await startProduction({validateBook,partSize},new URL('../',import.meta.url))
    }catch{
      console.error('生产服务未启动，请检查运行环境')
      process.exitCode=1
    }
  }
}else await development()

async function development(){
  const {ledgerServer}=await import('./service.mjs')
  const {postgresDatabase}=await import('./database.mjs')
  mkdirSync('private',{recursive:true,mode:0o700})
  const online=process.argv.includes('--online')
  const keyFile=process.env.GOLD_ADMIN_FILE||(online?'private/online-admin.key':'')
  if(online&&!process.env.GOLD_ADMIN_KEY&&!process.env.GOLD_ADMIN_FILE){
    try{writeFileSync(keyFile,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})}
    catch(e){if(e.code!=='EEXIST')throw e}
  }
  const adminKey=process.env.GOLD_ADMIN_KEY||(keyFile?readFileSync(keyFile,'utf8').trim():'')
  if(online&&!adminKey)throw Error('请配置管理密钥')
  const usePrisma=process.argv.includes('--prisma')||!!(online&&process.env.GOLD_PG_SCHEMA)
  async function openDatabase(){
    if(usePrisma){
      const {PGHOST,PGDATABASE,PGUSER,GOLD_PG_SCHEMA}=process.env
      if(!online||!PGHOST||!PGDATABASE||!PGUSER||!GOLD_PG_SCHEMA||process.env.GOLD_DATABASE_URL)
        throw Error('Prisma 试验入口需要显式设置 PGHOST、PGDATABASE、PGUSER 和 GOLD_PG_SCHEMA，不能混用 GOLD_DATABASE_URL')
      const {openPilot}=await import('../dist/server/db/pilot.js')
      try{return await openPilot({},GOLD_PG_SCHEMA)}
      catch{throw Error('Prisma 启动检查失败，请核对连接、权限、零外键及迁移基线。')}
    }
    if(!online)return null
    return postgresDatabase(process.env.GOLD_DATABASE_URL?
      {connectionString:process.env.GOLD_DATABASE_URL}:
      {database:process.env.PGDATABASE||'goldledger_online',host:process.env.PGHOST||(process.platform==='darwin'?'/tmp':'localhost')})
  }
  const database=await openDatabase()
  const server=ledgerServer({path:'private/platform.sqlite',adminKey,database})
  server.listen(Number(process.env.PORT||8787),'127.0.0.1',()=>{
    console.log('黄金账户 http://127.0.0.1:'+server.address().port)
    if(online)console.log(usePrisma?'Prisma 联网账本已启用':'PostgreSQL 联网账本已启用')
    console.log(adminKey?'控制台 /admin':'云备份未启用，仅本机记账')
  })
}
