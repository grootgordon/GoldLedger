// Disposable, synthetic provider for native integration tests on an isolated host.
// Never point the test connection at an existing business database.
const {randomBytes}=require('node:crypto')
const {once}=require('node:events')
const fs=require('node:fs/promises')
const {basename,dirname,join,resolve,sep}=require('node:path')
const {Client}=require('pg')
const {ledgerServer}=require('../server/service.mjs')
const {deploy}=require('../dist/server/db/deploy.js')
const {openPilot}=require('../dist/server/db/pilot.js')

async function main(){
  const {PGUSER,PGHOST,PGDATABASE,GOLD_PG_TEST,PGOPTIONS,GOLD_DATABASE_URL}=process.env
  const args=process.argv.slice(2)
  const port=Number(args.find(x=>x.startsWith('--port='))?.slice(7))
  const arg=args.find(x=>x.startsWith('--out='))?.slice(6)
  if(GOLD_PG_TEST!=='1'||!PGUSER||!PGHOST||!PGDATABASE||PGOPTIONS||GOLD_DATABASE_URL||
      !Number.isInteger(port)||port<1024||port>65535||!arg||args.length!==2||
      !/^[A-Za-z0-9_-]+\.json$/.test(basename(arg)))throw Error()
  const folder=await fs.realpath(dirname(resolve(arg)))
  const root=await fs.realpath(join(__dirname,'..'))
  const info=await fs.stat(folder)
  if(folder===root||folder.startsWith(root+sep)||!info.isDirectory()||
    (process.getuid&&(info.uid!==process.getuid()||(info.mode&0o077)!==0)))throw Error()
  const output=join(folder,basename(arg))
  const random=()=>randomBytes(24).toString('hex')
  const schema='gl_native_'+random()
  const key=random(),login={username:'演示设备',password:random()}
  const admin=new Client({connectionTimeoutMillis:5000})
  let db,created=false,server,written=false,stopped=false
  let stop
  const wait=new Promise(done=>{stop=()=>{stopped=true;done()}})
  process.on('SIGTERM',stop)
  process.on('SIGINT',stop)
  await admin.connect()
  try{
    await admin.query('CREATE SCHEMA '+schema)
    created=true
    await deploy(schema,'init')
    if(stopped)return
    db=await openPilot({},schema)
    server=ledgerServer({database:db,adminKey:key})
    server.listen(port,'127.0.0.1')
    await once(server,'listening')
    const origin='http://127.0.0.1:'+port
    const reply=await fetch(origin+'/api/admin/operators',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
      body:JSON.stringify({...login,role:'owner'})})
    if(!reply.ok)throw Error()
    if(stopped)return
    const temp=join(folder,'tmp-'+random())
    try{
      await fs.writeFile(temp,JSON.stringify({origin,...login}),{flag:'wx',mode:0o600})
      await fs.link(temp,output)
      written=true
    }finally{await fs.unlink(temp).catch(()=>{})}
    console.log('隔离模拟账本已就绪')
    await wait
  }finally{
    try{
      if(written)await fs.unlink(output).catch(()=>{process.exitCode=1})
      if(server?.listening)await new Promise(done=>server.close(done))
      else if(db)await db.close()
    }finally{
      try{if(created)await admin.query('DROP SCHEMA '+schema+' CASCADE')}
      finally{await admin.end()}
    }
  }
}
main().catch(()=>{
  console.error('模拟账本未能启动或清理，请核对隔离库、端口、私有临时目录和迁移状态。')
  process.exitCode=1
})
