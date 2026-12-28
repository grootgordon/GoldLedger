// Run once from an authorized scheduler or maintenance console. Secrets never
// appear in the arguments, Prometheus text file or final diagnostic.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomBytes} from 'node:crypto'
import {writeFile,stat,rename,realpath,chmod} from 'node:fs/promises'
import {join,isAbsolute,sep} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('..',import.meta.url))
const args=process.argv.slice(2)
const vault=async(...args)=>{
  const {stdout}=await promisify(execFile)(process.execPath,['server/ops/vault.mts',...args],
    {cwd:root,env:process.env,timeout:50*60*1000})
  return stdout.trim()
}
async function emit(dir,text){
  const path=join(dir,'.running-'+randomBytes(10).toString('hex'))
  await writeFile(path,text,{flag:'wx',mode:0o644})
  await chmod(path,0o644)
  await rename(path,join(dir,'goldledger-backup.prom'))
}
async function backup(){
  if(args.length!==5||!args.every(isAbsolute))throw Error()
  const [site,keys,local,remote]=args
  const metrics=await realpath(args[4])
  const base=await realpath(root)
  if(metrics===base||metrics.startsWith(base+sep)||!(await stat(metrics)).isDirectory())throw Error()
  try{
    const name=await vault('create',keys,local,site)
    if(!/^ledger-\d{17}-[a-f0-9]{20}$/.test(name))throw Error()
    if((await stat(local)).dev===(await stat(remote)).dev)throw Error()
    const copy=await vault('mirror',keys,join(local,name),remote)
    if(!/^ledger-\d{17}-[a-f0-9]{20}$/.test(copy))throw Error()
    const readings=await vault('status',keys,remote)
    if(!readings.split('\n').every(line=>/^goldledger_backup_[a-z_]+ \d+$/.test(line)))throw Error()
    await emit(metrics,readings+'\ngoldledger_backup_job_failed 0\n')
    console.log('归档及第二存储卷的密文复核通过')
  }catch(error){
    await emit(metrics,'goldledger_backup_job_failed 1\ngoldledger_backup_check_failed 1\n')
    throw error
  }
}
backup().catch(()=>{
  console.error('备份未完成，请检查两个独立存储卷、归档凭据、源库和可用空间')
  process.exitCode=1
})
