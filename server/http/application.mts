import type {IncomingMessage,ServerResponse} from 'node:http'
import {readFile} from 'node:fs/promises'
import {object,reject,type OnlineDB} from '../db/access.mts'
import {BusinessConflict} from '../db/business.mts'
import {OriginalBytes} from '../db/proofs.mts'
import type {Execute} from '../db/workflow.mts'
import {writeHistory} from './history.mts'
import {parseSubmission} from './submission.mts'
import {createOnlineRoutes} from './online.mts'

const privateCsp="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
const files=new Map([
  ['/','dist/web/enterprise/index.html'],['/index.html','dist/web/enterprise/index.html'],
  ['/app.js','dist/web/enterprise/app.js'],['/app.css','dist/web/enterprise/app.css'],
  ['/admin','server/operators.html'],['/admin.html','server/operators.html'],
  ['/admin.js','dist/web/enterprise/admin.js'],['/admin.css','dist/web/enterprise/app.css'],
  ['/touch.png','dist/web/touch.png'],
  ...['AGPL-3.0-only','pinyin-pro','fflate'].map(name=>['/licenses/'+name+'.txt','dist/web/licenses/'+name+'.txt'] as const)
])

export function requiredAssets(){
  return new Set(files.values())
}

async function asset(url:string,res:ServerResponse,root:URL){
  const file=files.get(url)
  if(!file)reject(404)
  const bytes=await readFile(new URL(file,root))
  const mime=file.endsWith('.png')?'image/png':(file.endsWith('.css')?'text/css':file.endsWith('.js')?
    'text/javascript':file.endsWith('.html')?'text/html':'text/plain')+'; charset=utf-8'
  res.setHeader('Content-Security-Policy',privateCsp)
  res.setHeader('Content-Type',mime)
  res.end(bytes)
}

export async function receive(req:IncomingMessage,max:number){
  if(Number(req.headers['content-length'])>max)reject(413)
  let length=0
  const chunks:Buffer[]=[]
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    length+=chunk.length
    if(length>max)reject(413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function json(req:IncomingMessage,max=4096):Promise<unknown>{
  const body=await receive(req,max)
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body))}catch{reject(400)}
}

function reply(res:ServerResponse,value:unknown){
  if(value instanceof OriginalBytes){
    res.setHeader('Content-Type',value.mime)
    res.setHeader('Content-Length',value.data.length)
    res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'")
    return res.end(value.data)
  }
  res.setHeader('Content-Type','application/json')
  res.end(JSON.stringify(value))
}

// Both the live gateway and the local test service use exactly these routes.
// The live gateway already restricted hosts, management paths and methods.
export function onlineHandler(db:OnlineDB,adminKey:string,execute:Execute,root:URL,production:boolean){
  if(production&&(!/^[A-Za-z0-9_-]{32,128}$/.test(adminKey)||!db.online||db.legacy||!db.access||
    !db.receipts||!db.cancellations||!db.facts||!db.originals||!db.workflow||!db.readTransaction))
    throw Error('缺少生产账本能力')
  const online=createOnlineRoutes(db,adminKey,execute)
  return async (req:IncomingMessage,res:ServerResponse)=>{
    const {method,url}=req
    if(!url)reject(400)
    if(method==='GET'&&!url.startsWith('/api/'))return asset(url,res,root)
    if(production&&method==='GET'&&url==='/api/ledger'){
      return writeHistory(req,res,async(head,readBody)=>object(await online(head,readBody)))
    }
    try{
      return reply(res,await online(req,async(max=4096)=>{
        if(method==='POST'&&url==='/api/ledger')return parseSubmission(await receive(req,max),!!db.receipts)
        return json(req,max)
      }))
    }catch(error){
      if(!(error instanceof BusinessConflict))throw error
      // Only a fixed reason and, for sales, the authorized current amount.
      res.statusCode=409
      return reply(res,{issue:error.issue,remaining:error.remaining})
    }
  }
}
