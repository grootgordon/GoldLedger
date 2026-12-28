import { createHash } from 'node:crypto'
import { object, reject, type Sql, type RequestHead } from './access.mts'

const maxBytes=10*1024*1024
const maxPixels=32_000_000
const maxSide=8192
const signature=/^data:image\/(png|jpeg|webp);base64,/
let processors=0

type Verified={bytes:string,mime:string,payload:Buffer,digest:Buffer}
const decoded=new WeakMap<object,Verified>()

// Keep a bounded number of large bodies in memory through receipt hashing,
// decoding and the final transaction. Slow senders never reserve a DB connection.
export function limitLargeBodies<T>(run:(req:RequestHead,read:(limit?:number)=>Promise<unknown>)=>Promise<T>) {
  let large=0
  return async (req:RequestHead,read:(limit?:number)=>Promise<unknown>)=>{
    const reserve=req.method==='POST'&&req.url==='/api/ledger'&&
      (req.headers['content-length']===undefined||Number(req.headers['content-length'])>256*1024)
    if(reserve&&large>=2)reject(429)
    if(reserve)large++
    try{return await run(req,read)}
    finally{if(reserve)large--}
  }
}

function checkPngChunks(data:Buffer) {
  if(data.length<45||data.readUInt32BE(0)!==0x89504e47||data.readUInt32BE(4)!==0x0d0a1a0a)reject(422)
  for(let p=8,i=0;p+12<=data.length&&i<32768;i++){
    const length=data.readUInt32BE(p)
    const kind=data.toString('latin1',p+4,p+8)
    if(kind==='acTL'||p+length+12>data.length)reject(422)
    p+=length+12
    if(kind==='IEND'){
      if(length!==0||p!==data.length)reject(422)
      return
    }
  }
  reject(422)
}

async function decode(file:unknown) {
  const data=object(file)
  const bytes=data.bytes
  if(typeof bytes!=='string'||bytes.length>14_000_000)reject(422)
  const cached=decoded.get(data)
  if(cached&&cached.bytes===bytes)return cached
  const match=signature.exec(bytes)
  if(!match)reject(422)
  const encoded=bytes.slice(match[0].length)
  const payload=Buffer.from(encoded,'base64')
  if(!payload.length||payload.length>maxBytes||payload.toString('base64')!==encoded)reject(422)
  const format=match[1]
  if(format==='png')checkPngChunks(payload)
  if(format==='jpeg'&&(payload.length<4||payload.readUInt16BE(0)!==0xffd8||
    payload.readUInt16BE(payload.length-2)!==0xffd9))reject(422)
  if(format==='webp'&&(payload.length<20||payload.toString('latin1',0,4)!=='RIFF'||
    payload.toString('latin1',8,12)!=='WEBP'||payload.readUInt32LE(4)!==payload.length-8))reject(422)
  // Header-only checks cannot detect a truncated scan. Decode into a small
  // throwaway buffer and keep the bytes supplied by the user as the original.
  const {default:sharp}=await import('sharp')
  try{
    const image=sharp(payload,{failOn:'warning',limitInputPixels:maxPixels,sequentialRead:true})
    const meta=await image.metadata()
    if(meta.format!==format||!meta.width||!meta.height||(meta.pages??1)!==1||
      meta.width>maxSide||meta.height>maxSide||meta.width*meta.height>maxPixels)reject(422)
    await image.timeout({seconds:5}).resize(32,32,{fit:'inside',withoutEnlargement:true}).raw().toBuffer()
  }catch{reject(422)}
  const value={bytes,mime:'image/'+format,payload,digest:createHash('sha256').update(payload).digest()}
  decoded.set(data,value)
  return value
}

export async function verifyProofs(files:unknown) {
  if(!Array.isArray(files)||files.length<1||files.length>9)reject(422)
  if(files.every(f=>f&&typeof f==='object'&&decoded.has(f)&&decoded.get(f)?.bytes===f.bytes)){
    return files.map(f=>decoded.get(f)!)
  }
  if(processors>=2)reject(429)
  processors++
  try{
    const result=[]
    for(const file of files){
      if(!file||typeof file!=='object'||Array.isArray(file))reject(422)
      result.push(await decode(file))
    }
    return result
  }finally{processors--}
}

export async function saveOriginal(sql:Sql,asset:string,index:number,picture:Verified) {
  await sql('INSERT INTO originals(asset,seq,mime,payload) VALUES(?,?,?,?)',asset,index,picture.mime,picture.payload)
  if(sql.originals)await sql('INSERT INTO original_checks(asset,size,digest) VALUES(?,?,?)',
    asset,picture.payload.length,picture.digest)
}

export class OriginalBytes {
  readonly mime:string
  readonly data:Buffer
  constructor(mime:string,data:Buffer){this.mime=mime;this.data=data}
}

export async function readOriginal(sql:Sql,asset:string,binary:boolean){
  const [file]=await sql(sql.originals?
    'SELECT p.mime,p.payload,c.size,c.digest FROM originals p LEFT JOIN original_checks c USING(asset) WHERE p.asset=?':
    'SELECT mime,payload FROM originals WHERE asset=?',asset)
  if(!file)reject(404)
  const {payload,mime}=file
  if(typeof mime!=='string'||!/^image\/(png|jpeg|webp)$/.test(mime)||!Buffer.isBuffer(payload))reject(500)
  if(sql.originals&&(file.size!==payload.length||!Buffer.isBuffer(file.digest)||
    !createHash('sha256').update(payload).digest().equals(file.digest)))reject(500)
  return binary?new OriginalBytes(mime,payload):{bytes:'data:'+mime+';base64,'+payload.toString('base64')}
}
