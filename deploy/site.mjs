import {lstat,readFile,realpath} from 'node:fs/promises'
import {join,isAbsolute,sep} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {origin} from '../server/http/config.mts'

const env=process.env
const root=fileURLToPath(new URL('..',import.meta.url))
const project=env.GOLD_COMPOSE_PROJECT||'goldledger'
const tag=env.GOLD_IMAGE_TAG||'local'
function checked(ok){
  if(!ok)throw Error()
}
async function settings(input){
  checked(input&&isAbsolute(input))
  const path=await realpath(input)
  const dir=await lstat(path)
  const base=await realpath(root)
  checked(dir.isDirectory()&&(dir.mode&0o077)===0&&path!==base&&!path.startsWith(base+sep))
  checked(dir.uid===process.getuid()&&/^[a-zA-Z0-9_./-]+$/.test(path))
  const file=join(path,'site.conf')
  const info=await lstat(file)
  checked(info.isFile()&&(info.mode&0o077)===0&&info.size<=1024)
  const text=await readFile(file,'utf8')
  const [line,value]=text.trim().split('\n')
  const address=origin(value?.slice('GOLD_PUBLIC_ORIGIN='.length))
  checked(line==='GOLD_SECRET_DIR='+path&&!address.port&&text===line+'\nGOLD_PUBLIC_ORIGIN='+address.origin+'\n')
  const keys=new Set()
  for(const name of ['admin','cluster','deployer','service','metrics','exporter']){
    const pathName=join(path,name)
    const item=await lstat(pathName)
    checked(item.isFile()&&item.nlink===1&&(item.mode&0o777)===0o444&&item.size===65)
    const secret=await readFile(pathName,'utf8')
    checked(/^[0-9a-f]{64}\n$/.test(secret)&&new Set(secret.trim()).size>=10)
    keys.add(secret)
  }
  checked(keys.size===6)
  return file
}

async function run(){
  const [input,action='status',...rest]=process.argv.slice(2)
  checked(rest.length===0&&/^[a-z0-9][a-z0-9_-]{0,50}$/.test(project)&&/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,80}$/.test(tag))
  const site=await settings(input)
  const base=['compose','--ansi','never','-p',project,'--env-file',site,'-f','deploy/compose.yaml']
  const cmd=async(args,capture=false)=>{
    const proc=spawn('docker',[...base,...args],{cwd:root,stdio:['ignore',capture?'pipe':'inherit','inherit'],
      env:{PATH:env.PATH,HOME:env.HOME,GOLD_IMAGE_TAG:tag}})
    let output=''
    if(capture)proc.stdout.on('data',data=>{output+=data})
    const [status]=await once(proc,'close')
    checked(status===0)
    return output.trim()
  }
  const up=(...services)=>cmd(['up','--no-build','-d','--wait','--wait-timeout','120',...services])
  const step=(...args)=>cmd(['--profile','ops','run','--rm','-T',...args])
  await cmd(['--profile','ops','config','--quiet'])
  if(action==='config')return
  if(action==='build')return cmd(['--profile','ops','build','tools','archiver','app','edge'])
  if(action==='status')return cmd(['ps','--all','--format','table {{.Service}}\t{{.Status}}'])
  if(action==='start')return up('db','app','edge')
  if(action==='stop')return cmd(['stop','--timeout','95','edge','app'])
  if(['audit','verify'].includes(action))return step('tools',action)
  const running=(await cmd(['ps','--services','--status','running'],true)).split('\n')
  if(running.some(name=>['edge','app'].includes(name))){
    console.error('请先停止外部访问和应用进程')
    throw Error()
  }
  if(['create','prepare-target'].includes(action)){
    await up('db')
    await step('provision')
    if(action==='create')await step('tools','init')
    return
  }
  if(['check','init','upgrade','recover','grant'].includes(action))return step('tools',action)
  throw Error()
}
run().catch(()=>{
  console.error('部署操作未完成，请核对服务目录、执行步骤、镜像与数据库状态。不要删除数据卷。')
  process.exitCode=1
})
