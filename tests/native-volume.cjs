// Isolated owner/editor device pair with 18 active synthetic peer accounts.
const {resolve,dirname,basename,join,sep,isAbsolute}=require('node:path')
const {realpath,stat,writeFile,link,unlink}=require('node:fs/promises')
const {randomBytes}=require('node:crypto')
const {phase}=require('./volume.cjs')
const {stats}=require('./load.cjs')
const {simulated}=require('./traffic.cjs')

async function main(){
  const args=process.argv.slice(2)
  const port=Number(args.find(x=>x.startsWith('--port='))?.slice(7))
  const file=args.find(x=>x.startsWith('--out='))?.slice(6)
  if(!Number.isInteger(port)||port<1024||port>65535||args.length!==2||!file||
    !isAbsolute(file)||!/^[A-Za-z0-9_-]+\.json$/.test(basename(file)))throw Error()
  const folder=await realpath(dirname(file))
  const root=await realpath(resolve(__dirname,'..'))
  const info=await stat(folder)
  if(folder===root||folder.startsWith(root+sep)||!info.isDirectory()||
     (process.getuid&&(info.uid!==process.getuid()||(info.mode&0o077)!==0)))throw Error()
  const out=join(folder,basename(file))
  const metrics={}
  function onResponse(path,method,status,ms){
    const key=path==='/api/ledger'&&method==='POST'?'write':path==='/api/ledger/summary'?'summary':
      path==='/api/revision'?'revision':path==='/api/login'?'login':path==='/api/search'?'search':'other'
    const values=metrics[key]??={times:[],codes:{}}
    values.times.push(ms)
    values.codes[status]=(values.codes[status]??0)+1
  }
  let stopped=false
  const pending=Promise.withResolvers()
  const stop=()=>{stopped=true;pending.resolve()}
  process.on('SIGTERM',stop)
  process.on('SIGINT',stop)
  const entries=Number(process.env.GOLD_LOAD_ROWS||100000)
  const users=Number(process.env.GOLD_LOAD_USERS||20)
  await simulated(entries,users,2,{port,onResponse},async(sample,edge)=>{
    if(stopped)return
    const [first,second]=sample.actors
    const temp=join(folder,'fixture-'+randomBytes(12).toString('hex'))
    try{
      const values={origin:edge.origin,username:first.username,password:first.password,
        secondUsername:second.username,secondPassword:second.password}
      await writeFile(temp,JSON.stringify(values),{mode:0o600,flag:'wx'})
      await link(temp,out)
    }finally{await unlink(temp).catch(()=>{})}
    try{
      phase('ready',{users,entries})
      await pending.promise
    }finally{await unlink(out)}
    for(const [route,values] of Object.entries(metrics))
      phase('device',{route,n:values.times.length,...stats(values.times),codes:values.codes})
  })
}
main().catch(()=>{
  console.error('设备负载夹具启动或核对失败，请检查独立集群、私有目录和端口。')
  process.exitCode=1
})
