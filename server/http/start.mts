import {access} from 'node:fs/promises'
import {productionConfig} from './config.mts'
import {createGateway} from './gateway.mts'
import {openPilot} from '../db/pilot.js'
import {makeExecutor,type Portable} from '../db/posting.mts'
import {onlineHandler,requiredAssets} from './application.mts'

async function production(portable:Portable,root:URL) {
  process.umask(0o077)
  if(process.execArgv.some(flag=>flag.startsWith('--inspect'))||process.env.NODE_OPTIONS)
    throw Error('生产服务禁止调试参数')
  const {gateway,pool,adminKey,schema}=await productionConfig(process.env)
  for(const name of requiredAssets())await access(new URL(name,root))
  const database=await openPilot(pool,schema,true)
  let service:ReturnType<typeof createGateway>
  try{
    service=createGateway(gateway,database,onlineHandler(database,adminKey,makeExecutor(portable),root,true))
  }catch(error){
    await database.close()
    throw error
  }
  await service.listen()
  let exiting=false
  const stop=()=>{
    if(exiting)return
    exiting=true
    service.close().then(()=>{
      console.log('生产服务已停止')
    },()=>{
      console.error('生产服务关停未完成，请核对提交结果')
      process.exitCode=1
    })
  }
  process.on('SIGINT',stop)
  process.on('SIGTERM',stop)
  console.log('生产服务已就绪')
}

// Never print driver exceptions, request contents, local paths or credentials.
export async function startProduction(portable:Portable,root:URL){
  try{await production(portable,root)}
  catch{
    console.error('生产服务未启动，请检查受限身份、密钥文件、迁移、端口和静态资源')
    process.exitCode=1
  }
}
