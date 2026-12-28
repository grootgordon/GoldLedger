import {randomBytes} from 'node:crypto'
import {mkdir,chmod,realpath,stat,writeFile} from 'node:fs/promises'
import {resolve,isAbsolute,dirname,basename,join,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {origin} from '../server/http/config.mts'

async function prepare(folder,address){
  if(process.argv.length!==4||!folder||!isAbsolute(folder)||!/^[a-zA-Z0-9_./-]+$/.test(folder))throw Error()
  const url=origin(address)
  if(url.port||!url.hostname.includes('.')||url.hostname.endsWith('.localhost')||
     url.hostname==='localhost'||/^[\d.]+$/.test(url.hostname))throw Error()
  const parent=await realpath(dirname(resolve(folder)))
  const here=await realpath(fileURLToPath(new URL('..',import.meta.url)))
  const path=join(parent,basename(resolve(folder)))
  if(!/^[a-zA-Z0-9_./-]+$/.test(path)||path===here||path.startsWith(here+sep))throw Error()
  process.umask(0o077)
  await mkdir(path,{mode:0o700})
  const info=await stat(path)
  if((info.mode&0o777)!==0o700)throw Error()
  // Compose bind mounts preserve the file mode. Only the protected parent and
  // the specific containers receiving each read-only mount can reach a file.
  for(const name of ['cluster','deployer','service','admin','metrics','exporter']){
    const dest=join(path,name)
    await writeFile(dest,randomBytes(32).toString('hex')+'\n',{flag:'wx',mode:0o400})
    await chmod(dest,0o444)
  }
  await writeFile(join(path,'site.conf'),'GOLD_SECRET_DIR='+path+'\nGOLD_PUBLIC_ORIGIN='+url.origin+'\n',
    {flag:'wx',mode:0o600})
}
prepare(...process.argv.slice(2)).then(()=>{
  console.log('已初始化独立密钥和 site.conf，请离线托管并仅向相应角色授权')
},()=>{
  console.error('初始化失败，请检查仓库外的新绝对目录、上级权限和 HTTPS 域名。禁止覆盖现有凭据。')
  process.exitCode=1
})
