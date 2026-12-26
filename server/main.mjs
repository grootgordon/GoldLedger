import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {ledgerServer} from './service.mjs'
import {postgresDatabase} from './database.mjs'

process.umask(0o077)
mkdirSync('private',{recursive:true,mode:0o700})
const online=process.argv.includes('--online')
const keyFile=process.env.GOLD_ADMIN_FILE||(online?'private/online-admin.key':'')
if(online&&!process.env.GOLD_ADMIN_KEY&&!process.env.GOLD_ADMIN_FILE){
  try{writeFileSync(keyFile,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})}
  catch(e){if(e.code!=='EEXIST')throw e}
}
const adminKey=process.env.GOLD_ADMIN_KEY||(keyFile?readFileSync(keyFile,'utf8').trim():'')
if(online&&!adminKey)throw Error('请配置管理密钥')
const database=online?await postgresDatabase(process.env.GOLD_DATABASE_URL?
  {connectionString:process.env.GOLD_DATABASE_URL}:
  {database:process.env.PGDATABASE||'goldledger_online',host:process.env.PGHOST||(process.platform==='darwin'?'/tmp':'localhost')}):null
const server=ledgerServer({path:'private/platform.sqlite',adminKey,database})
server.listen(Number(process.env.PORT||8787),'127.0.0.1',()=>{
  console.log('黄金账户 http://127.0.0.1:'+server.address().port)
  if(online)console.log('PostgreSQL 联网账本已启用')
  console.log(adminKey?'控制台 /admin':'云备份未启用，仅本机记账')
})
