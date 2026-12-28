// Read-only operator check. No business session, administrative credential or recovery identity is used.
import {constants} from 'node:fs'
import {lstat,open,statfs} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {get} from 'node:http'

const root=fileURLToPath(new URL('..',import.meta.url))
const fail=()=>{throw Error('核对未完成')}
const required=['age_seconds','snapshot_timestamp_seconds','last_success_timestamp_seconds','bytes','check_failed']

export function parseStatus(text,job=false){
  if(typeof text!=='string'||text.length>1024)fail()
  const fields=job?[...required,'job_failed']:required
  const result={}
  for(const line of text.trimEnd().split('\n')){
    const match=/^goldledger_backup_([a-z_]+) (0|[1-9]\d*)$/.exec(line)
    if(!match||!fields.includes(match[1])||Object.hasOwn(result,match[1]))fail()
    const value=Number(match[2])
    if(!Number.isSafeInteger(value))fail()
    result[match[1]]=value
  }
  if(Object.keys(result).length!==fields.length||result.check_failed!==0||(job&&result.job_failed!==0)||
    !result.bytes||!result.snapshot_timestamp_seconds||
    result.last_success_timestamp_seconds<result.snapshot_timestamp_seconds)fail()
  return result
}

export function currentCopy(job,copy,now=Math.floor(Date.now()/1000)){
  for(const key of ['snapshot_timestamp_seconds','last_success_timestamp_seconds','bytes']){
    if(job[key]!==copy[key])return false
  }
  const age=now-copy.snapshot_timestamp_seconds
  return age>=0&&age<=900&&copy.age_seconds<=900&&job.age_seconds<=900&&
    copy.last_success_timestamp_seconds<=now
}

export function probe(port,path){
  return new Promise(resolve=>{
    const request=get({host:'127.0.0.1',port,path,agent:false,headers:{Host:'127.0.0.1:8788',Connection:'close'}},res=>{
      let content=''
      res.on('data',chunk=>{
        if(content.length+chunk.length>32)request.destroy()
        else content+=chunk
      })
      res.on('end',()=>finish(res.statusCode===200&&content==='ok\n'))
      res.on('error',()=>finish(false))
      res.on('aborted',()=>finish(false))
    })
    const timer=setTimeout(()=>{request.destroy();finish(false)},4000)
    function finish(value){clearTimeout(timer);resolve(value)}
    request.on('error',()=>finish(false))
  })
}

async function lastJob(folder){
  const fd=await open(join(folder,'goldledger-backup.prom'),
    constants.O_NOFOLLOW|constants.O_NONBLOCK|constants.O_RDONLY)
  try{
    const entry=await fd.stat()
    if(!entry.isFile()||entry.nlink!==1||entry.size>1024||(entry.mode&0o022))fail()
    const buffer=Buffer.alloc(1025)
    const {bytesRead}=await fd.read(buffer)
    if(bytesRead!==entry.size)fail()
    return parseStatus(buffer.subarray(0,bytesRead).toString(),true)
  }finally{await fd.close()}
}

async function signedCopy(keys,remote){
  const {stdout}=await promisify(execFile)(process.execPath,['server/ops/vault.mts','status',keys,remote],{
    cwd:root,timeout:15*60*1000,maxBuffer:8192,env:{PATH:process.env.PATH,LC_ALL:'C'}
  })
  return parseStatus(stdout)
}

async function volume(folder){
  const info=await lstat(folder)
  if(!info.isDirectory()||(info.mode&0o077)!==0||info.uid!==process.getuid())fail()
  const {blocks,bavail}=await statfs(folder,{bigint:true})
  if(blocks<=0n||bavail<0n||bavail>blocks)fail()
  return {device:info.dev,free:Number(100n*bavail/blocks)}
}

export async function review({keys,local,remote,text,port=8788},report){
  if(![keys,local,remote,text].every(value=>typeof value==='string'&&isAbsolute(value)))fail()
  let passed=true
  function result(ok,yes,no){
    if(!ok)passed=false
    report(ok?'通过　'+yes:'检查　'+no)
  }
  const [live,ready]=await Promise.all([probe(port,'/livez'),probe(port,'/readyz')])
  result(live,'服务正在响应','服务未响应，请检查进程与本机管理端口。')
  result(ready,'数据库与账本已就绪','账本未就绪，请检查数据库和部署版本，先不要重新记账。')
  const [first,second]=await Promise.all([local,remote].map(dir=>volume(dir).catch(()=>null)))
  const separate=first&&second&&first.device!==second.device
  result(separate,'本机和第二卷分离','请核对两个存储卷的挂载状态和目录权限。')
  for(const [label,state] of [['本机备份卷',first],['第二备份卷',second]]){
    if(state)result(state.free>=15,label+'可用 '+state.free+'%',label+'可用空间不足 15%，请保留原件并扩容。')
  }
  const record=await lastJob(text).catch(()=>null)
  result(record,'最近一次备份任务报告成功','备份任务失败或记录不可用，请检查调度和归档。')
  if(!separate)return false
  const copy=await signedCopy(keys,remote).catch(()=>null)
  result(copy,'第二卷最新密文已验签并核对内容','第二卷复核未通过或已超 15 分钟，请核对文件、验签材料和时钟。')
  if(record&&copy){
    const fresh=currentCopy(record,copy)
    result(fresh,'任务和副本一致，快照距今约 '+copy.age_seconds+' 秒',
      '任务和第二卷不一致或快照时间异常。若正在归档，请等待结束后再查。')
  }
  return passed
}

if(import.meta.main){
  try{
    const [keys,local,remote,text,...rest]=process.argv.slice(2)
    if(rest.length||process.env.NODE_DEBUG||process.env.DEBUG)fail()
    const port=process.env.GOLD_COMPOSE_TEST==='1'?18788:8788
    const ok=await review({keys,local,remote,text,port},line=>console.log(line))
    if(!ok)process.exitCode=1
    console.log('本机只读检查完成。外网证书、通知送达和空库恢复须另行验证。')
  }catch{
    console.error('请提供四个绝对路径，依次为日常验签目录、本机归档目录、第二卷目录和备份指标目录。')
    process.exitCode=2
  }
}
