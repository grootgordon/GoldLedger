import {isMainThread,parentPort,Worker,workerData} from 'node:worker_threads'
import {object,reject,type Dict} from '../db/access.mts'
import {prepare} from '../db/protocol.mts'

type Receipt=ReturnType<typeof prepare>
type Parsed={command:Dict,receipt:Receipt}
type Answer={parsed:Parsed}|{status:number}

// Only a server-created instance carries a precomputed receipt digest. An HTTP
// body with fields called "receipt" or "command" is still just an ordinary command.
export class Submission {
  readonly command:Dict
  readonly receipt:Receipt
  constructor(parsed:Parsed){
    this.command=parsed.command
    this.receipt=parsed.receipt
  }
}

export function asSubmission(value:unknown,supported:boolean){
  if(value instanceof Submission)return value
  const command=object(value)
  return new Submission({command,receipt:prepare(command,supported)})
}

function decode(bytes:Uint8Array,supported:boolean){
  let value
  try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
  catch{reject(400)}
  return asSubmission(value,supported)
}

const kind='ledger-submission'

if(!isMainThread&&parentPort&&workerData?.kind===kind){
  let result:Answer
  try{result={parsed:decode(workerData.bytes,workerData.supported)}}
  catch(error){
    const status=(error as {status?:number}).status
    result={status:status===400||status===422?status:503}
  }
  parentPort.postMessage(result)
}

// The existing admission gate holds at most two large bodies through commit.
// Give parsing and canonicalization their own short-lived heap, without a DB,
// application credentials, persistent files or user-controlled module paths.
export async function parseSubmission(body:Buffer,supported:boolean) {
  if(body.length<=256*1024)return decode(body,supported)
  const bytes=body.buffer instanceof ArrayBuffer&&body.byteOffset===0&&body.byteLength===body.buffer.byteLength?
    body.buffer:Uint8Array.from(body).buffer
  const result=await new Promise<Answer>(resolve=>{
    const worker=new Worker(new URL(import.meta.url),{
      workerData:{kind,bytes:new Uint8Array(bytes),supported},transferList:[bytes],
      env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:24}
    })
    let answer:Answer|undefined
    const timer=setTimeout(()=>{void worker.terminate()},12000)
    worker.once('message',(message:Answer)=>{answer=message})
    worker.once('error',()=>{answer={status:503}})
    worker.once('exit',code=>{
      clearTimeout(timer)
      resolve(code===0&&answer?answer:{status:503})
    })
  })
  if('status' in result)reject(result.status)
  return new Submission(result.parsed)
}
