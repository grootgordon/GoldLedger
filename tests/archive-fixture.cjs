const {id,day,proof}=require('./tenant.cjs')
const {cluster,deployTarget,runtimeTarget}=require('./cluster.cjs')
const {grantExporter}=require('../dist/server/ops/archiver.mjs')
const {openPilot}=require('../dist/server/db/pilot.js')
const {onlineRoutes}=require('../server/online.mjs')

const settings=(target,account=target.credentials)=>({schema:target.schema,database:target.database,
  host:process.env.PGHOST,port:process.env.PGPORT||'5432',...account})
function apiFor(db,key){
  const run=onlineRoutes(db,key)
  return (path,token,body)=>run({method:body?'POST':'GET',url:'/api/'+path,headers:
    token?{authorization:'Bearer '+token}:{}},async()=>body)
}
async function data(t){
  const lab=await cluster(t)
  const source=await lab.fresh()
  const reader=await lab.role('archive')
  await lab.admin.query('GRANT CONNECT ON DATABASE '+source.database+' TO '+reader.user)
  await deployTarget(source,'init')
  await runtimeTarget(source,'grant')
  await grantExporter(source.manager,source.schema,reader.user)
  const key=id()+id(),credentials={username:'归档验收',password:id()}
  const db=await openPilot(source.service,source.schema,true)
  try{
    const api=apiFor(db,key)
    await api('admin/operators',key,{...credentials,role:'owner'})
    const {token}=await api('login',null,credentials)
    const write=(revision,command)=>api('ledger',token,{operationId:id(),revision,...command})
    const dir={names:['库存'],profiles:[{type:'本店',stock:true}],links:[[]],labels:[],archived:[]}
    await write(0,{action:'directory',directory:dir,opening:[1000]})
    dir.names.push('供应甲')
    dir.profiles.push({type:'公司',stock:true})
    dir.links.push([])
    await write(1,{action:'directory',directory:dir,opening:[1000,0]})
    const buy=await write(2,{action:'create',t:0,a:1,b:1,d:day,w:3215,total:52000})
    const ref=buy.row.id
    await write(3,{action:'payment',reference:ref,payment:{amount:30920,method:'现金',by:'经办',time:day+' 12:00'}})
    const operationId=id()
    const attached=await write(4,{operationId,action:'attach',reference:ref,payment:0,files:[proof]})
    const asset=attached.row.pays[0].files[0].asset
    const move=await write(5,{action:'create',t:1,a:1,b:0,d:day,w:200})
    await write(6,{action:'void',reference:move.row.id,reason:'模拟录入错误'})
    const stopped=id()
    await api('operations/'+stopped+'/resolve',token,{revision:7})
    const {code}=await api('invitations',token,{username:'待加入',role:'viewer'})
    const worker={username:'模拟归档记账',password:id()}
    const {id:member}=await api('admin/operators',key,{...worker,role:'editor'})
    await api('workflow',token,{operationId:id(),action:'policy',member,mode:'approval',previous:'direct'})
    const {token:writer}=await api('login',null,worker)
    const order={operationId:id(),action:'create',t:2,a:0,b:0,w:111,d:day,scope:{names:['库存','库存'],mode:'approval'}}
    const submitted=await api('ledger',writer,order)
    const before=await api('ledger',token)
    const save=()=>write(7,{action:'create',t:2,a:0,b:0,d:day,w:75})
    const blank=async()=>{
      const result=await lab.fresh()
      await lab.disconnect(result.manager)
      return result
    }
    return {lab,source,key,credentials,dumpSettings:settings(source,reader),reader,token,save,asset,code,
      before,blank,operationId,attached,stopped,order,submitted,worker,writer,close:()=>db.close()}
  }catch(error){await db.close();throw error}
}
module.exports={data,apiFor,settings}
