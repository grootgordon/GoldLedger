const {randomBytes}=require('node:crypto')
const {mkdtemp,writeFile,rm}=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {once}=require('node:events')
const {createServer}=require('node:net')
const {request}=require('node:http')
const {spawn}=require('node:child_process')
const assert=require('node:assert/strict')

const token=()=>randomBytes(32).toString('hex')
async function freePorts(...names) {
  const servers=[]
  try{
    const ports={}
    for(const name of names){
      const s=createServer()
      servers.push(s)
      s.listen(0,'127.0.0.1')
      await once(s,'listening')
      ports[name]=String(s.address().port)
    }
    return ports
  }finally{
    await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))))
  }
}
async function config(t,target) {
  const dir=await mkdtemp(join(tmpdir(),'goldledger-http-'))
  t.after(()=>rm(dir,{recursive:true}))
  async function file(name,value){
    const path=join(dir,name)
    await writeFile(path,value+'\n',{mode:0o600,flag:'wx'})
    return path
  }
  const admin=token(),metrics=token(),password=target?.service.password||token()
  const base=target?.env(target.service)??{PGDATABASE:'gl_unit',PGHOST:'127.0.0.1',PGUSER:'gl_service',GOLD_PG_SCHEMA:'ledger'}
  delete base.PGPASSWORD
  const env={...base,...await freePorts('PORT','GOLD_ADMIN_PORT'),NODE_ENV:'production',
    GOLD_PUBLIC_ORIGIN:'https://ledger.example.org',
    GOLD_ADMIN_FILE:await file('admin',admin),GOLD_METRICS_FILE:await file('metrics',metrics),
    GOLD_PG_PASSWORD_FILE:await file('database',password)}
  return {env,admin,metrics,password,file,dir}
}

function send(env,path,options={}){
  const {admin=false,body,token,proxy=!admin,method=body===undefined?'GET':'POST',headers={},raw=false,client,
    chunks,timeout=15000}=options
  const port=admin?env.GOLD_ADMIN_PORT:env.PORT
  const origin=new URL(admin?(env.GOLD_ADMIN_ORIGIN||'http://127.0.0.1:'+port):env.GOLD_PUBLIC_ORIGIN)
  return new Promise((resolve,reject)=>{
    const req=request({port,host:'127.0.0.1',path,method,agent:options.agent??false,headers:{
      Host:origin.host,...(proxy&&{'X-Forwarded-Host':origin.host,'X-Forwarded-Proto':origin.protocol.slice(0,-1),
        'X-Forwarded-For':client||'192.0.2.1'}),
      ...(token&&{Authorization:'Bearer '+token}),...(body!==undefined&&{'Content-Type':'application/json'}),
      ...headers
    }},res=>{
      const buffer=[]
      res.on('data',data=>buffer.push(data))
      res.on('error',()=>reject(Error('读取响应中断')))
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,bytes:Buffer.concat(buffer)}))
    })
    req.setTimeout(timeout,()=>req.destroy())
    req.on('error',()=>reject(Error('隔离连接未完成')))
    if(chunks)for(const part of chunks)req.write(part)
    req.end(body===undefined?undefined:raw?body:JSON.stringify(body))
  })
}
async function production(env,options={}){
  const {expectFailure=false,argv=['--production','--online','--prisma'],cwd}=options
  const child=spawn(process.execPath,['--max-old-space-size=768','--no-strip-types','server/main.mjs',...argv],{env,cwd,stdio:['ignore','pipe','pipe']})
  const done=once(child,'close')
  let output='',errors=''
  child.stderr.on('data',data=>{errors+=data})
  const started=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('生产入口启动超时')),18000)
    child.stdout.on('data',data=>{
      output+=data
      if(output.includes('生产服务已就绪')){clearTimeout(timer);resolve(true)}
    })
    child.once('close',()=>{clearTimeout(timer);resolve(false)})
  })
  try{
    const ok=await started
    assert.equal(ok,!expectFailure,'隔离启动结果不符')
    if(!ok){
      assert.equal((await done)[0],1)
      assert.match(errors,/生产服务/)
    }
  }catch(error){
    if(child.exitCode===null)child.kill('SIGKILL')
    await done
    throw error
  }
  async function stop(){
    if(child.exitCode===null)child.kill('SIGTERM')
    const timer=setTimeout(()=>child.kill('SIGKILL'),25000)
    try{
      const [code]=await done
      assert.equal(code,0,'生产服务未平滑退出')
      assert.match(output,/生产服务已停止/)
    }finally{clearTimeout(timer)}
  }
  return {child,stop,leaked:items=>items.some(item=>item&&(output+errors).includes(item))}
}
module.exports={config,send,production,freePorts}
