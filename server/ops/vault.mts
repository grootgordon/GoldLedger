import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,randomBytes,sign,verify,type KeyObject} from 'node:crypto'
import {constants} from 'node:fs'
import {lstat,mkdir,open,writeFile,realpath,mkdtemp,rename,rm,chmod,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve,dirname,basename,sep,isAbsolute} from 'node:path'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {once} from 'node:events'
import {Transform,Writable} from 'node:stream'
import {pipeline} from 'node:stream/promises'

const random=()=>randomBytes(10).toString('hex')
const home=await realpath('.')
const external=(path:string)=>path!==home&&!path.startsWith(home+sep)
const privateMode=(mode:number)=>(mode&0o077)===0
const hash=(blob:Buffer)=>createHash('sha256').update(blob).digest('hex')
const env={PATH:process.env.PATH,LC_ALL:'C'}
const utc=(value:unknown)=>typeof value==='string'&&new Date(value).toISOString()===value
function check(ok:unknown):asserts ok {
  if(!ok)throw Error('备份条件未满足')
}
function apart(a:string,b:string){
  check(a!==b&&!a.startsWith(b+sep)&&!b.startsWith(a+sep))
}
async function folder(input:string,fresh=false) {
  check(input&&isAbsolute(input))
  const absolute=resolve(input)
  const path=join(await realpath(dirname(absolute)),basename(absolute))
  check(external(path)&&path!==sep)
  if(fresh)await mkdir(path,{mode:0o700})
  const info=await lstat(path)
  check(info.isDirectory()&&privateMode(info.mode))
  if(process.getuid)check(info.uid===process.getuid())
  return path
}
async function sync(path:string){
  const fd=await open(path,'r')
  try{await fd.sync()}finally{await fd.close()}
}
async function small(path:string) {
  const fd=await open(path,constants.O_NOFOLLOW|constants.O_NONBLOCK|constants.O_RDONLY)
  try{
    const st=await fd.stat()
    check(st.isFile()&&st.nlink===1&&privateMode(st.mode)&&st.size>=1&&st.size<=16384)
    return await fd.readFile()
  }finally{await fd.close()}
}
async function save(path:string,body:string|Buffer) {
  await writeFile(path,body,{flag:'wx',mode:0o600})
  await sync(path)
}
const publicKey=async(dir:string)=>createPublicKey({key:await small(join(dir,'verify.pub')),format:'der',type:'spki'})
const privateKey=async(dir:string)=>createPrivateKey({key:await small(join(dir,'signing.key')),format:'der',type:'pkcs8'})
const signature=(key:KeyObject,message:string)=>sign(null,Buffer.from(message),key).toString('base64')
function validate(key:KeyObject,message:string,signed:unknown) {
  check(key.asymmetricKeyType==='ed25519'&&typeof signed==='string')
  const data=Buffer.from(signed,'base64')
  check(data.length===64&&data.toString('base64')===signed&&verify(null,Buffer.from(message),key,data))
}
async function initialize(online:string,offline:string){
  apart(resolve(online),resolve(offline))
  const source=await folder(online,true)
  const recovery=await folder(offline,true)
  apart(source,recovery)
  const identity=join(recovery,'identity.key'),recipient=join(source,'recipient.pub')
  const keygen=promisify(execFile)
  await keygen('age-keygen',['-o',identity],{env,timeout:30000})
  await keygen('age-keygen',['-y','-o',recipient,identity],{env,timeout:30000})
  for(const path of [identity,recipient]){
    await chmod(path,0o600)
    await sync(path)
  }
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  await save(join(source,'signing.key'),privateKey.export({format:'der',type:'pkcs8'}))
  const publicBytes=publicKey.export({format:'der',type:'spki'})
  for(const dir of [source,recovery])await save(join(dir,'verify.pub'),publicBytes)
  await save(join(source,'recipient.sig'),signature(privateKey,'GoldLedger recipient '+hash(await small(recipient))))
  for(const dir of [source,recovery]){await sync(dir);await sync(dirname(dir))}
  console.log('已生成两套独立材料。请将恢复目录隔离保管，归档主机只保留第一套。')
}

type Receipt={format:1,created:string,sealed:string,bytes:number,sha256:string}
type Signed=Receipt&{signature:string}
function message(c:Receipt) {
  return ['GoldLedger encrypted backup',c.format,c.created,c.sealed,c.bytes,c.sha256].join('\n')
}
async function verified(dir:string,keys:string):Promise<Signed>{
  const meta=JSON.parse((await small(join(dir,'receipt.json'))).toString('utf8')) as Signed
  check(meta.format===1&&utc(meta.created)&&utc(meta.sealed)&&Number.isSafeInteger(meta.bytes)&&meta.bytes>128&&
    /^[a-f0-9]{64}$/.test(meta.sha256)&&Object.keys(meta).length===6)
  validate(await publicKey(keys),message(meta),meta.signature)
  return meta
}

function compute(){
  const checksum=createHash('sha256')
  let bytes=0
  const stream=new Transform({transform(chunk:Buffer,encoding,callback){
    checksum.update(chunk)
    bytes+=chunk.length
    callback(null,chunk)
  }})
  return {stream,finish:()=>({bytes,sha256:checksum.digest('hex')})}
}

function probe(){
  let created='',prefix=Buffer.alloc(0)
  const stream=new Transform({transform(chunk:Buffer,encoding,callback){
    try{
      if(!created){
        prefix=Buffer.concat([prefix,chunk.subarray(0,2054)])
        const end=prefix.indexOf(10)
        if(end>=0&&prefix.length>=end+6){
          const meta=JSON.parse(prefix.subarray(0,end).toString('utf8'))
          check(end<=2048&&meta.format===1&&utc(meta.created)&&
            prefix.subarray(end+1,end+6).toString()==='PGDMP')
          created=meta.created
          prefix=Buffer.alloc(0)
        }else check(prefix.length<=2053)
      }
      callback(null,chunk)
    }catch{callback(Error('转储格式无效'))}
  }})
  return {stream,created(){check(created);return created}}
}

type Command=[string,string[],NodeJS.ProcessEnv]
function worker(mode:'dump'|'restore',site?:string):Command{
  if(site){
    check(isAbsolute(site))
    const tag=process.env.GOLD_IMAGE_TAG||'local'
    const project=process.env.GOLD_COMPOSE_PROJECT||'goldledger'
    check(/^[a-z0-9][a-z0-9_-]{0,50}$/.test(project)&&/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,80}$/.test(tag))
    const opts=['compose','--ansi','never','-p',project,'--env-file',join(site,'site.conf'),
      '-f','deploy/compose.yaml','--profile','ops','run','--rm','--no-deps','-T',
      '--env','GOLD_ARCHIVE_PIPE=1',...(mode==='restore'?['--env','GOLD_RESTORE_TARGET=goldledger']:[]),
      mode==='dump'?'archiver':'loader']
    return ['docker',opts,{...env,HOME:process.env.HOME,GOLD_IMAGE_TAG:tag}]
  }
  return [process.execPath,['dist/server/ops/pgcopy.mjs',mode],{...process.env,GOLD_ARCHIVE_PIPE:'1'}]
}
function child([program,args,environment]:Command) {
  const proc=spawn(program,args,{env:environment,stdio:'pipe'})
  proc.stderr.resume()
  const limit=setTimeout(()=>proc.kill('SIGTERM'),45*60*1000)
  const done=once(proc,'close').then(([code])=>{check(code===0)}).finally(()=>clearTimeout(limit))
  return {proc,done}
}
type Task=ReturnType<typeof child>
async function complete(tasks:Task[],flows:Promise<unknown>[]) {
  const pending=[...tasks.map(t=>t.done),...flows]
  try{await Promise.all(pending)}
  catch(error){
    for(const {proc} of tasks){
      proc.stdout.destroy()
      proc.stdin.destroy()
      if(proc.exitCode===null)proc.kill('SIGTERM')
    }
    const force=setTimeout(()=>{for(const {proc} of tasks)if(proc.exitCode===null)proc.kill('SIGKILL')},5000)
    try{await Promise.allSettled(pending)}
    finally{clearTimeout(force)}
    throw error
  }
}

const snapshotName=/^ledger-[0-9]{17}-[0-9a-f]{20}$/
async function pendingDirectory(root:string,work:(dir:string)=>Promise<Signed>) {
  const temp=await mkdtemp(join(root,'.writing-'))
  try{
    const receipt=await work(temp)
    const name='ledger-'+receipt.created.replace(/\D/g,'')+'-'+random()
    check(snapshotName.test(name))
    await save(join(temp,'receipt.json'),JSON.stringify(receipt)+'\n')
    await sync(join(temp,'ledger.age'))
    await sync(temp)
    await rename(temp,join(root,name))
    await sync(root)
    return name
  }catch(error){
    await rm(temp,{recursive:true})
    throw error
  }
}

async function create(keys:string,root:string,site?:string){
  apart(keys,root)
  const recipient=join(keys,'recipient.pub')
  const key=await privateKey(keys),trusted=await publicKey(keys)
  const policy='GoldLedger recipient '+hash(await small(recipient))
  validate(trusted,policy,(await small(join(keys,'recipient.sig'))).toString())
  validate(trusted,policy,signature(key,policy))
  return pendingDirectory(root,async dir=>{
    const file=await open(join(dir,'ledger.age'),'wx',0o600)
    const digest=compute(),header=probe()
    const producer=child(worker('dump',site))
    producer.proc.stdin.end()
    const encryptor=child(['age',['--encrypt','-R',recipient],env])
    await complete([producer,encryptor],[
      pipeline(producer.proc.stdout,header.stream,encryptor.proc.stdin),
      pipeline(encryptor.proc.stdout,digest.stream,file.createWriteStream())
    ])
    const info:Receipt={format:1,created:header.created(),sealed:new Date().toISOString(),...digest.finish()}
    check(info.bytes>128)
    return {...info,signature:signature(key,message(info))}
  })
}

async function copyVerified(keys:string,dir:string,output:Writable) {
  const signed=await verified(dir,keys)
  const src=await open(join(dir,'ledger.age'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  const digest=compute()
  try{
    const info=await src.stat()
    check(info.isFile()&&privateMode(info.mode)&&info.size===signed.bytes&&info.nlink===1)
    await pipeline(src.createReadStream({autoClose:false}),digest.stream,output)
  }finally{await src.close()}
  const actual=digest.finish()
  check(actual.bytes===signed.bytes&&actual.sha256===signed.sha256)
  return signed
}

async function replica(keys:string,source:string,root:string) {
  apart(source,root)
  apart(keys,root)
  return pendingDirectory(root,async dir=>{
    const file=await open(join(dir,'ledger.age'),'wx',0o600)
    try{return await copyVerified(keys,source,file.createWriteStream())}
    finally{await file.close()}
  })
}

const discard=()=>new Writable({write(_data,encoding,callback){callback()}})
async function unpack(keys:string,source:string,restore:boolean,site?:string){
  apart(keys,source)
  const identity=join(keys,'identity.key')
  await small(identity)
  const dir=await mkdtemp(join(tmpdir(),'gl-open-'))
  const path=join(dir,'archive.age')
  try{
    // Stage only ciphertext in a fresh owner-only directory. Validate the
    // pinned signing key and encrypted bytes before invoking the receiver.
    const file=await open(path,'wx',0o600)
    let signed:Signed
    try{signed=await copyVerified(keys,source,file.createWriteStream())}
    finally{await file.close()}
    const decrypt=()=>child(['age',['--decrypt','-i',identity,path],env])
    const probeHeader=probe(),first=decrypt()
    first.proc.stdin.end()
    await complete([first],[pipeline(first.proc.stdout,probeHeader.stream,discard())])
    check(probeHeader.created()===signed.created)
    if(restore){
      const opener=decrypt(),consumer=child(worker('restore',site))
      opener.proc.stdin.end()
      consumer.proc.stdout.resume()
      await complete([opener,consumer],[pipeline(opener.proc.stdout,consumer.proc.stdin)])
    }
    return signed
  }finally{await rm(dir,{recursive:true})}
}

async function latest(keys:string,root:string) {
  const files=(await readdir(root)).filter(name=>snapshotName.test(name)).sort()
  const last=files.at(-1)
  check(last)
  const signed=await copyVerified(keys,await folder(join(root,last)),discard())
  const seconds=Math.ceil((Date.now()-Date.parse(signed.created))/1000)
  check(seconds>=0)
  console.log('goldledger_backup_age_seconds '+seconds)
  console.log('goldledger_backup_snapshot_timestamp_seconds '+Math.floor(Date.parse(signed.created)/1000))
  console.log('goldledger_backup_last_success_timestamp_seconds '+Math.floor(Date.parse(signed.sealed)/1000))
  console.log('goldledger_backup_bytes '+signed.bytes)
  console.log('goldledger_backup_check_failed 0')
  if(seconds>900)process.exitCode=2
}

async function main(){
  process.umask(0o077)
  const [mode,a,b,c,...extra]=process.argv.slice(2)
  check(extra.length===0&&a&&b&&!process.env.NODE_DEBUG&&!process.env.DEBUG)
  if(mode==='init'&&!c)return initialize(a,b)
  const keys=await folder(a),path=await folder(b)
  apart(keys,path)
  if(mode==='create'){
    const name=await create(keys,path,c?await folder(c):undefined)
    await copyVerified(keys,join(path,name),discard())
    console.log(name)
    return
  }
  if(mode==='mirror'&&c){
    const dest=await folder(c)
    const name=await replica(keys,path,dest)
    await copyVerified(keys,join(dest,name),discard())
    console.log(name)
    return
  }
  if(mode==='status'&&!c)return latest(keys,path)
  if(mode==='verify'&&!c){
    const result=await unpack(keys,path,false)
    console.log('来源、签名、密文与解密核对通过，快照时间 '+result.created)
    return
  }
  if(mode==='restore'){
    const result=await unpack(keys,path,true,c?await folder(c):undefined)
    console.log('已还原隔离副本，快照时间 '+result.created+'。保持停写，完成 recover 和复核后才能接入。')
    return
  }
  throw Error()
}
main().catch(()=>{
  if(process.argv[2]==='status')console.log('goldledger_backup_check_failed 1')
  console.error('归档操作未完成，请核查路径、权限、密钥、接收库和工具版本。保留原库并禁止切换。')
  process.exitCode=1
})
