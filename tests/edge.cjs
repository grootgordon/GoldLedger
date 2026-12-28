const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFile,writeFile,copyFile}=require('node:fs/promises')
const {join}=require('node:path')
const {request}=require('node:https')
const {setTimeout:delay}=require('node:timers/promises')
const {execFile,spawn}=require('node:child_process')
const {promisify}=require('node:util')
const {once}=require('node:events')
const {cluster,deployTarget,runtimeTarget}=require('./cluster.cjs')
const {config,freePorts,production}=require('./http-fixture.cjs')
const {id,day}=require('./tenant.cjs')

async function run(name,args,options) {
  try{await promisify(execFile)(name,args,{...options,timeout:15000})}
  catch{throw Error('请核对 Caddy、OpenSSL 和代理配置')}
}

function call(site,ca,path,{token,headers,body}={}){
  const {port,hostname,host}=new URL(site)
  return new Promise((resolve,reject)=>{
    const client=request({hostname:'127.0.0.1',port,servername:hostname,agent:false,ca,
      method:body?'POST':'GET',path,headers:{Host:host,Origin:site,
        ...(token&&{Authorization:'Bearer '+token}),...(body&&{'Content-Type':'application/json'}),...headers}},response=>{
      const data=[]
      response.on('data',chunk=>data.push(chunk))
      response.on('end',()=>resolve({code:response.statusCode,headers:response.headers,bytes:Buffer.concat(data)}))
      response.on('error',()=>reject(Error('响应中断')))
    })
    client.setTimeout(12000,()=>client.destroy())
    client.on('error',error=>reject(Object.assign(Error('HTTPS 测试请求未成功'),{code:error.code})))
    client.end(body?JSON.stringify(body):undefined)
  })
}

test('真实 Caddy、HTTPS、受限账本和独立管理端，错误证书与跨域访问均拒绝',async t=>{
  const lab=await cluster(t)
  const target=await lab.fresh()
  await deployTarget(target,'init')
  await runtimeTarget(target,'grant')
  const {env,dir,admin,metrics}=await config(t,target)
  const {pub,priv}=await freePorts('pub','priv')
  const web=env.GOLD_PUBLIC_ORIGIN='https://ledger.example.org:'+pub
  const consoleSite=env.GOLD_ADMIN_ORIGIN='https://control.example.org:'+priv
  const proxy={HOME:dir,PATH:process.env.PATH,XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir,
    GOLD_PUBLIC_ORIGIN:web,GOLD_WEB_UPSTREAM:'127.0.0.1:'+env.PORT,
    GOLD_CONTROL_UPSTREAM:'127.0.0.1:'+env.GOLD_ADMIN_PORT}
  await run('caddy',['validate','--config','deploy/Caddyfile'],{env:proxy})
  await run('openssl',['req','-new','-newkey','rsa:2048','-x509','-nodes','-days','1',
    '-subj','/CN=ledger.example.org','-addext','subjectAltName=DNS:ledger.example.org,DNS:control.example.org',
    '-keyout','local.key','-out','local.pem'],{cwd:dir,env:proxy})
  const ca=await readFile(join(dir,'local.pem'))
  await copyFile('deploy/routes.caddy',join(dir,'routes.caddy'))
  const settings=(await readFile('deploy/Caddyfile','utf8')).split('import routes.caddy')[0]
    .replace('admin off','admin off\n\tauto_https disable_redirects')
  const site=(url,block)=>url+' {\n\tbind 127.0.0.1\n\ttls local.pem local.key\n\timport '+block+'\n}\n'
  await writeFile(join(dir,'Caddyfile'),settings+'import routes.caddy\n'+site(web,'ledger')+site(consoleSite,'control'))
  const service=await production(env)
  const edge=spawn('caddy',['run','--config','Caddyfile'],{cwd:dir,env:proxy,stdio:['ignore','pipe','pipe']})
  const done=once(edge,'close')
  let output=''
  edge.stdout.on('data',chunk=>{output+=chunk})
  edge.stderr.on('data',chunk=>{output+=chunk})
  try{
    const end=Date.now()+10000
    for(;;) {
      try{
        const reply=await call(web,ca,'/api/config')
        assert.equal(reply.code,200,'公共站点代理转发')
        break
      }catch(error){
        if(error.code!=='ECONNREFUSED'||Date.now()>=end||edge.exitCode!==null)throw error
        await delay(50)
      }
    }
    await assert.rejects(call(web,undefined,'/'),{code:'DEPTH_ZERO_SELF_SIGNED_CERT'})
    const expect=async(url,path,code,options)=>{
      const result=await call(url,ca,path,options)
      assert.equal(result.code,code,'代理返回 '+result.code+'，预期 '+code+' '+path.split('/').slice(0,3).join('/'))
      return result
    }
    const main=await expect(web,'/',200)
    assert.equal(main.headers['strict-transport-security'],'max-age=31536000')
    assert.equal(main.headers.server,undefined)
    assert.match(main.headers['content-security-policy'],/frame-ancestors 'none'/)
    for(const path of ['/admin','/admin.js','/admin.css','/api/admin/operators','/metrics','/readyz','/livez'])
      await expect(web,path,404,{token:admin})
    await expect(web,'/api/config',403,{headers:{Origin:consoleSite}})
    await expect(web,'/api/config',200,{headers:{'X-Forwarded-For':'192.0.2.7,192.0.2.8',
      'X-Forwarded-Host':'other.example.org','X-Forwarded-Proto':'http'}})
    await expect(consoleSite,'/api/config',404)
    await expect(consoleSite,'/admin',200)
    await expect(consoleSite,'/metrics',401,{token:admin})
    await expect(consoleSite,'/metrics',200,{token:metrics})
    const account={username:'代理验收',password:id()}
    await expect(consoleSite,'/api/admin/operators',200,{body:{...account,role:'owner'},token:admin})
    const {token}=JSON.parse((await expect(web,'/api/login',200,{body:account})).bytes)
    const directory={names:['库存'],labels:[],profiles:[{type:'本店',stock:true}],links:[[]],archived:[]}
    const save=body=>expect(web,'/api/ledger',200,{body,token})
    await save({revision:0,action:'directory',operationId:id(),directory,opening:[1000]})
    const op=id()
    const entry={operationId:op,action:'create',revision:1,t:2,a:0,b:0,d:day,w:123}
    const first=JSON.parse((await save(entry)).bytes)
    assert.deepEqual(JSON.parse((await save(entry)).bytes),first)
    assert.equal((JSON.parse((await expect(web,'/api/ledger/summary',200,{token})).bytes)).entries,1)
    await expect(web,'/api/logout',200,{token,body:{}})
    await expect(web,'/api/revision',401,{token})
    assert.ok([token,op,metrics,admin,account.username,account.password].every(value=>!output.includes(value)))
  }finally{
    if(edge.exitCode===null)edge.kill('SIGTERM')
    const timer=setTimeout(()=>edge.kill('SIGKILL'),8000)
    try{await done}
    finally{clearTimeout(timer);await service.stop()}
  }
})
