import {mkdirSync,readFileSync} from 'node:fs'
import {ledgerServer} from './service.mjs'
process.umask(0o077)
mkdirSync('private',{recursive:true,mode:0o700})
const adminKey=process.env.GOLD_ADMIN_KEY||(
  process.env.GOLD_ADMIN_FILE?readFileSync(process.env.GOLD_ADMIN_FILE,'utf8').trim():''
)
const server=ledgerServer({path:'private/platform.sqlite',adminKey})
server.listen(Number(process.env.PORT||8787),'127.0.0.1',()=>{
  console.log('黄金账户 http://127.0.0.1:'+server.address().port)
  console.log(adminKey?'控制台 /admin':'云备份未启用，仅本机记账')
})
