import {onlineRoutes} from './online.mjs'
import {sqliteDatabase} from './database.mjs'
import {createServer} from 'node:http'
import {createHash,timingSafeEqual,randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileLimit} from '../src/portable.mjs'

const hash=s=>createHash('sha256').update(s).digest()
const invalid=status=>{throw Object.assign(Error('request rejected'),{status})}
const asset=/^\/(?:index\.html|touch\.png|(?:native|journal-export|book14|overview|parties|date-picker|native-menu|views15|card-order|tags15|entry14|transfer|ledger14)\.js|licenses\/(?:AGPL-3.0-only|pinyin-pro|fflate)\.txt)$/
const consoleAsset=/^\/(?:admin\.html|admin\.js)$/
async function receive(req,max){
  if(Number(req.headers['content-length'])>max)invalid(413)
  let length=0
  const chunks=[]
  for await(const chunk of req){
    length+=chunk.length
    if(length>max)invalid(413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function json(req,max=4096){
  const body=await receive(req,max)
  try{return JSON.parse(body)}catch{invalid(400)}
}
function settings(input){
  const {notice,quote}=input||{}
  if(typeof notice!=='string'||notice.length>160)invalid(400)
  if(quote!==null){
    if(!Number.isSafeInteger(quote?.cents)||quote.cents<1||quote.cents>99999999||
      typeof quote.day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(quote.day)||
      !Number.isFinite(Date.parse(quote.day))||new Date(quote.day).toISOString().slice(0,10)!==quote.day)invalid(400)
    return {notice,quote:{day:quote.day,cents:quote.cents}}
  }
  return {notice,quote:null}
}
export function ledgerServer({path,adminKey,database}){
  if(adminKey&&!/^[A-Za-z0-9_-]{32,128}$/.test(adminKey))throw Error('请使用 32 至 128 位随机管理密钥')
  const db=database||sqliteDatabase(path)
  const online=db.online&&!db.legacy?onlineRoutes(db,adminKey):null
  async function newAccount(rows,token){
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))invalid(400)
    const [user]=await rows('INSERT INTO users(auth,joined) VALUES(?,?) ON CONFLICT(auth) DO NOTHING RETURNING id',hash(token),new Date().toISOString())
    if(!user)invalid(409)
    return user.id
  }
  async function overview(params){
    const page=Number(params.get('page')||1),limit=20
    const id=params.get('id')||'',filter=params.get('filter')||'all'
    if(!Number.isSafeInteger(page)||page<1||page>1000000||id&&!/^[1-9]\d{0,14}$/.test(id))invalid(400)
    const ago=days=>new Date(Date.now()-days*86400000).toISOString()
    const week=ago(7),month=ago(30)
    const users=await db.rows(`SELECT u.id,u.active,u.joined,count(b.id) AS copies,
        max(b.created) AS latest,coalesce(sum(length(b.payload)),0) AS bytes
        FROM users u LEFT JOIN backups b ON u.id=b.owner GROUP BY u.id ORDER BY u.id DESC`)
    const metrics={total:users.length,enabled:0,disabled:0,joined:0,never:0,week:0,month:0,stale:0,bytes:0,copies:0}
    const matches=[]
    if(!['all','enabled','disabled','joined','never','week','month','stale'].includes(filter))invalid(400)
    for(const u of users){
      u.copies=Number(u.copies);u.bytes=Number(u.bytes)
      const flags={enabled:!!u.active,disabled:!u.active,joined:u.joined>=week,never:!u.latest,
        week:u.latest>=week,month:u.latest>=month,stale:!!u.latest&&u.latest<month}
      for(const [k,v] of Object.entries(flags))if(v)metrics[k]++
      metrics.bytes+=u.bytes;metrics.copies+=u.copies
      if((!id||String(u.id)===id)&&(filter==='all'||flags[filter]))matches.push(u)
    }
    return {config:await getConfig(),metrics,total:matches.length,page,limit,users:matches.slice((page-1)*limit,page*limit)}
  }
  const getConfig=async()=>JSON.parse((await db.rows('SELECT content FROM config WHERE id=1'))[0]?.content||'{"notice":"","quote":null}')
  const origins=new Set(['https://localhost','capacitor://localhost','wails://wails','http://wails.localhost'])
  async function handle(req,res){
    const method=req.method,url=req.url
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Referrer-Policy','no-referrer')
    if(url.startsWith('/api/')&&!url.startsWith('/api/admin/')&&origins.has(req.headers.origin)){
      res.setHeader('Vary','Origin')
      res.setHeader('Access-Control-Allow-Origin',req.headers.origin)
      res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type')
      res.setHeader('Access-Control-Allow-Methods','GET, POST')
      if(method==='OPTIONS'){res.writeHead(204);return res.end()}
    }
    function reply(value){
      res.setHeader('Content-Type','application/json')
      res.end(JSON.stringify(value))
    }
    if(method==='GET'&&!url.startsWith('/api/')){
      const file=url==='/'?'/index.html':url==='/admin'?'/admin.html':url
      if(!asset.test(file)&&!consoleAsset.test(file)&&(online||file!=='/cloud.mjs'))invalid(404)
      const root=consoleAsset.test(file)?'.':file==='/cloud.mjs'?'../src':online?'../dist/web':'../www'
      const bytes=await readFile(new URL(root+(online&&consoleAsset.test(file)?file.replace('admin','operators'):file),import.meta.url))
      res.setHeader('Content-Type',file==='/touch.png'?'image/png':(file.endsWith('html')?'text/html':file.endsWith('js')?'text/javascript':'text/plain')+'; charset=utf-8')
      return res.end(bytes)
    }
    if(online)return reply(await online(req,max=>json(req,max)))
    if(method==='GET'&&url==='/api/config')return reply({...await getConfig(),backups:!!adminKey,online:!!adminKey&&!!db.online})
    const auth=req.headers.authorization
    if(!adminKey||!auth?.startsWith('Bearer '))invalid(401)
    const token=auth.slice(7)
    if(method==='POST'&&url==='/api/register'){
      const {invite}=(await json(req))||{}
      if(typeof invite!=='string'||!/^[a-f0-9]{32}$/.test(invite))invalid(400)
      const id=await db.transaction(async rows=>{
        if(!(await rows('DELETE FROM invites WHERE digest=? AND expires>? RETURNING expires',hash(invite),Date.now())).length)invalid(403)
        return newAccount(rows,token)
      })
      return reply({id})
    }
    if(url.startsWith('/api/admin/')){
      if(!timingSafeEqual(hash(token),hash(adminKey)))invalid(401)
      if(method==='GET'&&url.split('?')[0]==='/api/admin/overview'){
        return reply(await overview(new URLSearchParams(url.split('?')[1])))
      }
      if(method==='POST'&&url==='/api/admin/invites'){
        const invite=randomBytes(16).toString('hex'),expires=Date.now()+7*86400000
        await db.rows('DELETE FROM invites WHERE expires<=?',Date.now())
        await db.rows('INSERT INTO invites VALUES(?,?)',hash(invite),expires)
        return reply({invite,expires})
      }
      if(method==='POST'&&url==='/api/admin/config'){
        const content=settings(await json(req))
        await db.rows('INSERT INTO config VALUES(1,?) ON CONFLICT(id) DO UPDATE SET content=excluded.content',JSON.stringify(content))
        return reply(content)
      }
      if(method==='POST'&&url==='/api/admin/users'){
        const data=await json(req)
        return reply({id:await newAccount(db.rows,data?.token)})
      }
      if(method==='POST'&&url==='/api/admin/status'){
        const data=await json(req)
        if(!Number.isSafeInteger(data?.id)||typeof data.active!=='boolean')invalid(400)
        const result=await db.rows('UPDATE users SET active=? WHERE id=? RETURNING id',+data.active,data.id)
        if(!result.length)invalid(404)
        return reply({ok:true})
      }
      invalid(404)
    }
    const [user]=await db.rows('SELECT id FROM users WHERE auth=? AND active=1',hash(token))
    if(!user)invalid(401)
    const owner=user.id
    if(db.online&&url==='/api/book'&&method==='GET'){
      const [head]=await db.rows('SELECT id AS owner,revision FROM users WHERE id=? AND active=1',owner)
      if(!head)invalid(401)
      return reply(head)
    }
    const version=/^\/api\/book\/(0|[1-9]\d{0,9})$/.exec(url)
    if(db.online&&version){
      const revision=Number(version[1])
      if(revision>2147483647)invalid(400)
      if(method==='GET'&&revision){
        const [row]=await db.rows('SELECT ledger FROM users WHERE id=? AND active=1 AND revision=?',owner,revision)
        if(!row)invalid(409)
        res.setHeader('Content-Type','application/octet-stream')
        return res.end(row.ledger)
      }
      if(method==='POST'){
        const bytes=await receive(req,fileLimit+28)
        if(bytes.length<29)invalid(400)
        const [head]=await db.rows('UPDATE users SET ledger=?,revision=revision+1 WHERE id=? AND active=1 AND revision=? RETURNING revision',bytes,owner,revision)
        if(!head)invalid(409)
        return reply(head)
      }
    }
    if(url==='/api/backups'&&method==='GET'){
      const copies=await db.rows('SELECT id,created,length(payload) AS size FROM backups WHERE owner=? ORDER BY id DESC',owner)
      return reply({owner,copies})
    }
    if(url==='/api/backups'&&method==='POST'){
      const bytes=await receive(req,fileLimit+28)
      if(bytes.length<29)invalid(400)
      const result=await db.transaction(async rows=>{
        const lock=db.online?' FOR UPDATE':''
        if(!(await rows('SELECT id FROM users WHERE id=? AND active=1'+lock,owner)).length)invalid(401)
        const [item]=await rows('INSERT INTO backups(owner,created,payload) VALUES(?,?,?) RETURNING id',owner,new Date().toISOString(),bytes)
        await rows('DELETE FROM backups WHERE owner=? AND id NOT IN (SELECT id FROM backups WHERE owner=? ORDER BY id DESC LIMIT 5)',owner,owner)
        return item
      })
      return reply(result)
    }
    const match=/^\/api\/backups\/(\d{1,16})$/.exec(url)
    if(method==='GET'&&match){
      const [item]=await db.rows('SELECT payload FROM backups WHERE owner=? AND id=?',owner,match[1])
      if(!item)invalid(404)
      res.setHeader('Content-Type','application/octet-stream')
      return res.end(item.payload)
    }
    invalid(404)
  }
  const server=createServer((req,res)=>handle(req,res).catch(e=>{
    if(!res.headersSent)res.writeHead(e.status||500)
    res.end()
  }))
  server.on('close',()=>db.close())
  return server
}
