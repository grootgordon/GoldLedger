import {createHash} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'

export const catalog=JSON.parse(readFileSync(new URL('./online-source.json',import.meta.url),'utf8'))
export const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
export const sha=data=>createHash('sha256').update(data).digest('hex')
const forbidden=/^(?:\.env.*|\.git|\.gradle|node_modules|private|build|bin|obj|generated|DerivedData|xcuserdata|local\.properties|gradle\.lockfile|secrets|screenshots|backups|recordings|dist|www)$/i
export function checkedPath(path){
  if(typeof path!=='string'||path.length>230||!/^[A-Za-z0-9._/@-]+$/.test(path)||
     path.split('/').some(piece=>!piece||piece==='.'||piece==='..'||forbidden.test(piece))||
     /\.(?:jks|keystore|env|pem|key|age|p8|p12|cer|pfx|provisionprofile|mobileprovision|csv|db|sqlite|pgdump|xlsx|log|tgz|tar|goldbackup|goldbook|apk|ipa|aab|zip|exe)$/i.test(path)||
     (/\.sql$/i.test(path)&&!/^prisma\/migrations\/\d{4}_[a-z_]+\/migration\.sql$/.test(path)))
    throw Error('交付清单含未允许的文件路径')
  return path
}
export function regularFile(base,path){
  const safe=checkedPath(path)
  const file=join(base,safe)
  // Inspect every component. A symlink to another reviewed directory is
  // unsafe too, even when both locations happen to be inside the checkout.
  let current=base
  for(const piece of safe.split('/')){
    current=join(current,piece)
    if(lstatSync(current).isSymbolicLink())throw Error('交付输入不能为符号链接')
  }
  const info=lstatSync(file)
  if(!info.isFile()||info.size>8*1024*1024)throw Error('交付输入类型或大小异常')
  return readFileSync(file)
}
export function sources(base=root){
  if(!/^\d+\.\d+\.\d+-rc\.\d+$/.test(catalog.version))throw Error('请核对候选版本')
  const files=new Map()
  const unique=new Set()
  let total=0
  for(const path of catalog.files){
    const folded=checkedPath(path).toLowerCase()
    if(unique.has(folded))throw Error('交付文件名重复')
    unique.add(folded)
    const bytes=regularFile(base,path)
    const digest=catalog.binary[path]
    if(digest ? digest!==sha(bytes) : bytes.includes(0)||/\.(?:jar|png|jpe?g|gif|webp)$/i.test(path))
      throw Error('二进制资源未复核或与清单不符')
    total+=bytes.length
    if(total>32*1024*1024)throw Error('交付输入总量异常')
    files.set(path,bytes)
  }
  for(const path of Object.keys(catalog.binary))if(!files.has(path))throw Error('资源未列入清单')
  // The repository front page also links to offline installers and screenshots.
  // The isolated source distribution has its own entry page and no screenshots.
  if(unique.has('readme.md'))throw Error('交付说明不得覆盖源文件')
  files.set('README.md',Buffer.from('# 黄金账户 · 企业联网版 '+catalog.version+'\n\n'+
    '仅供隔离验收。先读[验收结论](docs/online-acceptance.md)、[联网指南](docs/online.md)和[隐私说明](PRIVACY.md)。\n\n'+
    '运行与维护见[部署](docs/deployment.md)、[接管升级](docs/upgrade.md)、[备份恢复](docs/backup-recovery.md)和[权限](docs/security.md)。\n\n'+
    '开发前阅读[协作规则](AGENTS.md)、[任务表](docs/online-work.md)及[决策记录](docs/adr/README.md)。'+
    '目录包含原生端、网页、服务、测试和运维源码。离线安装包及截图不随此包提供。\n\n'+
    '许可为 [AGPL-3.0-only](LICENSE)。第三方许可见 [licenses](licenses/)。\n'))
  return files
}
export function archive(top,files){
  if(!/^[a-zA-Z][a-zA-Z0-9-]{0,48}$/.test(top))throw Error('压缩包目录无效')
  const entries=Object.create(null)
  for(const name of [...files.keys()].sort()){
    const mode=name.endsWith('.sh')||name.endsWith('/gradlew')?0o100755:0o100644
    entries[top+'/'+checkedPath(name)]=[files.get(name),{
      level:6,os:3,attrs:mode*65536,mtime:new Date(2000,0,1)
    }]
  }
  // Source validation works in a fresh extraction, before installing packages.
  return createRequire(import.meta.url)('fflate').zipSync(entries)
}
