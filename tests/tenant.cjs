// Each test owns a disposable schema. No production URL, account or ledger file is read.
const assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto')
const {once}=require('node:events')
const {Client}=require('pg')
const {ledgerServer}=require('../server/service.mjs')

const id=()=>randomBytes(16).toString('hex')
const day='2026-01-02'
const proof={type:'模拟凭证',src:'文件',bytes:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}
const empty=()=>({names:[],profiles:[],links:[],labels:[],archived:[]})

async function tenant(t){
  const {PGHOST,PGUSER,PGDATABASE,GOLD_PG_TEST}=process.env
  assert.ok(GOLD_PG_TEST&&PGHOST&&PGUSER&&PGDATABASE,'请显式设置 PostgreSQL 隔离测试库')
  const {versions,migration}=require('../dist/server/db/history.js')
  const {prismaDatabase}=require('../dist/server/db/prisma.js')
  const admin=new Client()
  await admin.connect()
  const schema='gl_test_'+id()
  let server,base,db
  const adminKey=id()+id()
  async function stop(){
    if(server?.listening)await new Promise(resolve=>{
      server.close(resolve)
      server.closeAllConnections()
    })
  }
  t.after(async()=>{
    try{
      await stop()
      await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')
    }finally{await admin.end()}
  })
  await admin.query('CREATE SCHEMA '+schema)
  await admin.query('SET search_path TO '+schema)
  for(const name of versions)await admin.query(migration(name))
  async function start(){
    db=await prismaDatabase({},schema)
    server=ledgerServer({database:db,adminKey})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    base='http://127.0.0.1:'+server.address().port
  }
  await start()
  function send(path,token,body){
    return fetch(base+'/api/'+path,{
      method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body),
      headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
      redirect:'error'
    })
  }
  async function api(path,token,body,status=200){
    const response=await send(path,token,body)
    // Do not include authorization, request contents or responses in failure messages.
    assert.equal(response.status,status,'HTTP '+response.status+' '+path.split('/')[0]+'，预期 '+status)
    return response.ok?response.json():null
  }
  const manage=(path,body,status)=>api('admin/'+path,adminKey,body,status)
  const login=async(username,password,device='Web')=>(await api('login',null,{username,password,device})).token
  const account=async(username='测试账本',role='owner')=>{
    const password=id()
    const {id:operator}=await manage('operators',{username,password,role})
    const token=await login(username,password)
    return {username,password,token,operator}
  }
  const grant=async(token,username,role='viewer',renew=false)=>{
    const {code}=await api('invitations',token,{username,role,renew})
    return (await api('join',null,{code,device:'Android'})).token
  }
  const save=(token,revision,data,status)=>api('ledger',token,{operationId:id(),revision,...data},status)
  const setup=async(token)=>{
    const directory=empty()
    const opening=[]
    for(const [i,name] of ['本店库存','模拟甲'].entries()){
      directory.names.push(name)
      directory.profiles.push({type:i?'公司':'本店',stock:true})
      directory.links.push([])
      opening.push(i?0:2000)
      await save(token,i,{action:'directory',directory,opening})
    }
    return directory
  }
  return {send,api,manage,login,account,grant,save,setup,admin,schema,adminKey,
    origin:()=>base,db:()=>db,restart:async()=>{await stop();await start()}}
}
module.exports={tenant,id,day,proof,empty}
