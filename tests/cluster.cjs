// Opt-in cluster fixtures. Every object is new and randomly named. The only
// database removed at teardown is one whose CREATE succeeded in this invocation.
const {Client}=require('pg')
const {execFile}=require('node:child_process')
const {promisify}=require('node:util')
const {resolve}=require('node:path')
const assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto')
const token=()=>randomBytes(24).toString('hex')

async function cluster(t){
  const {GOLD_PG_CLUSTER_TEST,PGHOST,PGUSER,PGDATABASE,GOLD_DATABASE_URL,GOLD_MIGRATION_URL,PGOPTIONS}=process.env
  assert.ok(GOLD_PG_CLUSTER_TEST==='1'&&PGHOST&&PGUSER&&PGDATABASE&&!GOLD_DATABASE_URL&&!GOLD_MIGRATION_URL&&!PGOPTIONS,
    '须明确指定隔离测试集群和 GOLD_PG_CLUSTER_TEST=1')
  const admin=new Client()
  const roles=[],databases=[],clients=new Set()
  await admin.connect()
  t.after(async()=>{
    try{
      for(const c of clients)await c.end()
      for(const name of databases)await admin.query('DROP DATABASE "'+name+'"')
      for(const name of roles)await admin.query('DROP ROLE "'+name+'"')
    }finally{await admin.end()}
  })
  async function role(prefix){
    const user='gl_'+prefix+'_'+randomBytes(8).toString('hex'),password=token()
    await admin.query('CREATE ROLE '+user+" LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE PASSWORD '"+password+"'")
    roles.push(user)
    return {user,password}
  }
  const owner=await role('deploy'),runtime=await role('app')
  async function connect(credentials){
    const client=new Client(credentials)
    await client.connect()
    clients.add(client)
    return client
  }
  async function disconnect(client){await client.end();clients.delete(client)}
  async function fresh({empty=false}={}){
    const database='gl_new_'+randomBytes(10).toString('hex')
    const schema='ledger'
    await admin.query('CREATE DATABASE '+database+' OWNER '+owner.user+' TEMPLATE template0')
    databases.push(database)
    await admin.query('REVOKE ALL ON DATABASE '+database+' FROM PUBLIC')
    await admin.query('GRANT CONNECT ON DATABASE '+database+' TO '+runtime.user)
    const credentials={...owner,database}
    const service={...runtime,database}
    const manager=await connect(credentials)
    await manager.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC')
    if(!empty)await manager.query('CREATE SCHEMA '+schema)
    await manager.query('SET search_path TO '+schema)
    const env=(as=credentials)=>({...process.env,PGDATABASE:database,PGUSER:as.user,PGPASSWORD:as.password,
      GOLD_PG_SCHEMA:schema,GOLD_RUNTIME_ROLE:runtime.user,CHECKPOINT_DISABLE:'1'})
    return {database,schema,credentials,service,manager,env}
  }
  return {admin,owner,runtime,connect,disconnect,fresh,role}
}

async function isolatedCommand(env,script,...args){
  try{
    const result=await promisify(execFile)(process.execPath,[resolve(script),...args],{timeout:150000,env})
    return result.stdout
  }catch(error){
    const code=String(error.code).replace(/[^0-9A-Z_-]/g,'')
    // Never echo the command line, environment or database driver messages.
    throw Error('隔离调用未成功，退出状态 '+code)
  }
}
const deployTarget=(target,mode)=>isolatedCommand(target.env(),'dist/server/db/deploy.js',mode)
const runtimeTarget=(target,mode)=>isolatedCommand(target.env(),'dist/server/db/runtime.js',mode)
module.exports={cluster,isolatedCommand,deployTarget,runtimeTarget}
