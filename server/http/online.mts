import {accessControl,checkWriteAccess,checkAppend,object,reject,visibleResult} from '../db/access.mts'
import {submit,receipt,readPage,readRevision,resolveOperation} from '../db/protocol.mts'
import {postDocument,decide,workflowPath,worklist} from '../db/workflow.mts'
import {asSubmission} from './submission.mts'
import {snapshot} from '../db/posting.mts'
import type {Actor,OnlineDB,Sql} from '../db/access.mts'
import type {Execute} from '../db/workflow.mts'
import {findEntry,readQuery} from '../db/queries.mts'
import {limitLargeBodies,readOriginal,verifyProofs} from '../db/proofs.mts'

export function createOnlineRoutes(db:OnlineDB,adminKey:string,execute:Execute){
  const access=accessControl(db,adminKey)
  return limitLargeBodies(async(req,read)=>{
    const {method,url}=req
    if(!url)reject(400)
    const route=await access(req,read)
    if(route.handled)return route.response
    const {authorize}=route
    const query=method==='POST'&&db.facts&&['/api/search','/api/report','/api/export'].includes(url)
    const processList=method==='GET'&&db.workflow&&workflowPath(url)
    const decision=method==='POST'&&db.workflow&&url==='/api/workflow'
    const revision=method==='GET'&&url==='/api/revision'
    const readOnly=query||processList||method==='GET'&&url.startsWith('/api/ledger/')||
      revision&&req.headers['goldledger-revision']!==undefined
    const transact=(work:(sql:Sql,actor:Actor)=>Promise<unknown>)=>{
      const run=async(sql:Sql)=>{
        const actor=await authorize(sql)
        const result=await work(sql,actor)
        return visibleResult(actor,result===null?null:object(result))
      }
      return readOnly&&db.readTransaction?db.readTransaction(run):db.transaction(run)
    }
    const command=method==='POST'&&url==='/api/ledger'
    const resolve=method==='POST'&&db.cancellations&&/^\/api\/operations\/([0-9a-f]{32})\/resolve$/.exec(url)
    const image=method==='GET'&&/^\/api\/originals\/([0-9a-f]{32})(\/bytes)?$/.exec(url)
    // Do not hold a connection or a book lock while receiving attachments.
    if((command||resolve||decision)&&(await authorize(db.rows)).role==='viewer')reject(403)
    const submission=command?asSubmission(await read(32*1024*1024),!!db.receipts):null
    const input=submission?.command??((resolve||query||decision)?object(await read()):{})
    const request=submission?.receipt??null
    if(command&&input.action==='attach'){
      // Legitimate replays of historical uploads keep their original result.
      if(request){
        const previous=await transact(async(sql,actor)=>{
          checkWriteAccess(actor,input)
          return receipt(sql,actor,request.id,request.hash,!!db.cancellations)
        })
        if(previous)return previous
      }
      await verifyProofs(input.files)
    }
    return transact(async(sql,op)=>{
      if(command){
        checkWriteAccess(op,input)
        return submit(sql,op,request,async locked=>{
          await checkAppend(sql,op,input)
          return postDocument(sql,op,input,request,execute,locked)
        },!!db.cancellations,req.headers['goldledger-return']==='summary')
      }
      if(processList)return worklist(sql,op,url)
      if(decision)return decide(sql,op,input,execute)
      if(query)return readQuery(sql,op,url,input)
      if(method==='GET'&&url.startsWith('/api/ledger/entry/'))return findEntry(sql,url)
      if(resolve)return resolveOperation(sql,op,resolve[1],input.revision)
      if(method==='GET'&&url.startsWith('/api/ledger/'))return readPage(sql,op,url,!!db.receipts)
      const lookup=method==='GET'&&db.receipts&&/^\/api\/operations\/([0-9a-f]{32})$/.exec(url)
      if(lookup){
        if(op.role==='viewer')reject(403)
        return receipt(sql,op,lookup[1],undefined,!!db.cancellations)
      }
      if(method==='GET'&&url==='/api/ledger')return snapshot(sql,op.username)
      if(revision)return readRevision(sql,op,req.headers['goldledger-revision'],!!db.receipts,req.headers['goldledger-work'])
      if(image){
        if(op.role==='viewer')reject(403)
        return readOriginal(sql,image[1],!!image[2])
      }
      reject(404)
    })
  })
}
