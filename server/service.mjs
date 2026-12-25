import {DatabaseSync} from 'node:sqlite'
import {createServer} from 'node:http'
import {createHash,timingSafeEqual,randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileLimit} from '../src/portable.mjs'

const hash=s=>createHash('sha256').update(s).digest()
const invalid=status=>{throw Object.assign(Error('request rejected'),{status})}
const asset=/^\/(?:index\.html|(?:native|journal-export|book14|overview|parties|date-picker|native-menu|views15|card-order|tags15|entry14|transfer|ledger14)\.js|licenses\/(?:AGPL-3.0-only|pinyin-pro|fflate)\.txt)$/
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
async function json(req){
  const body=await receive(req,4096)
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
export function ledgerServer({path,adminKey}){
  if(adminKey&&!/^[A-Za-z0-9_-]{32,128}$/.test(adminKey))throw Error('请使用 32 至 128 位随机管理密钥')
  const db=new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,auth BLOB NOT NULL UNIQUE,active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS backups(id INTEGER PRIMARY KEY AUTOINCREMENT,owner INTEGER NOT NULL REFERENCES users(id),created TEXT NOT NULL,payload BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS by_owner ON backups(owner,id);
    CREATE TABLE IF NOT EXISTS invites(digest BLOB PRIMARY KEY,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY CHECK(id=1),content TEXT NOT NULL);`)
  if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='joined')){
    db.exec('ALTER TABLE users ADD COLUMN joined TEXT')
  }
  function newAccount(token){
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))invalid(400)
    const result=db.prepare('INSERT OR IGNORE INTO users(auth,joined) VALUES(?,?)').run(hash(token),new Date().toISOString())
    if(!result.changes)invalid(409)
    return result.lastInsertRowid
  }
  function overview(params){
    const page=Number(params.get('page')||1),limit=20
    const id=params.get('id')||'',filter=params.get('filter')||'all'
    if(!Number.isSafeInteger(page)||page<1||page>1000000||id&&!/^[1-9]\d{0,14}$/.test(id))invalid(400)
    const ago=days=>new Date(Date.now()-days*86400000).toISOString()
    const week=ago(7),month=ago(30)
    const users=db.prepare(`SELECT u.id,u.active,u.joined,count(b.id) AS copies,
        max(b.created) AS latest,coalesce(sum(length(b.payload)),0) AS bytes
        FROM users u LEFT JOIN backups b ON u.id=b.owner GROUP BY u.id ORDER BY u.id DESC`).all()
    const metrics={total:users.length,enabled:0,disabled:0,joined:0,never:0,week:0,month:0,stale:0,bytes:0,copies:0}
    const matches=[]
    if(!['all','enabled','disabled','joined','never','week','month','stale'].includes(filter))invalid(400)
    for(const u of users){
      const flags={enabled:!!u.active,disabled:!u.active,joined:u.joined>=week,never:!u.latest,
        week:u.latest>=week,month:u.latest>=month,stale:!!u.latest&&u.latest<month}
      for(const [k,v] of Object.entries(flags))if(v)metrics[k]++
      metrics.bytes+=u.bytes;metrics.copies+=u.copies
      if((!id||String(u.id)===id)&&(filter==='all'||flags[filter]))matches.push(u)
    }
    return {config:getConfig(),metrics,total:matches.length,page,limit,users:matches.slice((page-1)*limit,page*limit)}
  }
  const getConfig=()=>JSON.parse(db.prepare('SELECT content FROM config WHERE id=1').get()?.content||'{"notice":"","quote":null}')
  async function handle(req,res){
    const method=req.method,url=req.url
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Referrer-Policy','no-referrer')
    if(url.startsWith('/api/')&&!url.startsWith('/api/admin/')&&req.headers.origin==='https://localhost'){
      res.setHeader('Access-Control-Allow-Origin','https://localhost')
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
      if(!asset.test(file)&&!consoleAsset.test(file)&&file!=='/cloud.mjs')invalid(404)
      const root=consoleAsset.test(file)?'.':file==='/cloud.mjs'?'../src':'../www'
      const bytes=await readFile(new URL(root+file,import.meta.url))
      res.setHeader('Content-Type',(file.endsWith('html')?'text/html':file.endsWith('js')?'text/javascript':'text/plain')+'; charset=utf-8')
      return res.end(bytes)
    }
    if(method==='GET'&&url==='/api/config')return reply({...getConfig(),backups:!!adminKey})
    const auth=req.headers.authorization
    if(!adminKey||!auth?.startsWith('Bearer '))invalid(401)
    const token=auth.slice(7)
    if(method==='POST'&&url==='/api/register'){
      const {invite}=(await json(req))||{}
      if(typeof invite!=='string'||!/^[a-f0-9]{32}$/.test(invite))invalid(400)
      db.exec('BEGIN IMMEDIATE')
      try{
        const result=db.prepare('DELETE FROM invites WHERE digest=? AND expires>?').run(hash(invite),Date.now())
        if(!result.changes)invalid(403)
        const id=newAccount(token)
        db.exec('COMMIT')
        return reply({id})
      }catch(e){db.exec('ROLLBACK');throw e}
    }
    if(url.startsWith('/api/admin/')){
      if(!timingSafeEqual(hash(token),hash(adminKey)))invalid(401)
      if(method==='GET'&&url.split('?')[0]==='/api/admin/overview'){
        return reply(overview(new URLSearchParams(url.split('?')[1])))
      }
      if(method==='POST'&&url==='/api/admin/invites'){
        const invite=randomBytes(16).toString('hex'),expires=Date.now()+7*86400000
        db.prepare('DELETE FROM invites WHERE expires<=?').run(Date.now())
        db.prepare('INSERT INTO invites VALUES(?,?)').run(hash(invite),expires)
        return reply({invite,expires})
      }
      if(method==='POST'&&url==='/api/admin/config'){
        const content=settings(await json(req))
        db.prepare('INSERT OR REPLACE INTO config VALUES(1,?)').run(JSON.stringify(content))
        return reply(content)
      }
      if(method==='POST'&&url==='/api/admin/users'){
        const data=await json(req)
        return reply({id:newAccount(data?.token)})
      }
      if(method==='POST'&&url==='/api/admin/status'){
        const data=await json(req)
        if(!Number.isSafeInteger(data?.id)||typeof data.active!=='boolean')invalid(400)
        const result=db.prepare('UPDATE users SET active=? WHERE id=?').run(+data.active,data.id)
        if(!result.changes)invalid(404)
        return reply({ok:true})
      }
      invalid(404)
    }
    const owner=db.prepare('SELECT id FROM users WHERE auth=? AND active=1').get(hash(token))?.id
    if(!owner)invalid(401)
    if(url==='/api/backups'&&method==='GET'){
      const copies=db.prepare('SELECT id,created,length(payload) AS size FROM backups WHERE owner=? ORDER BY id DESC').all(owner)
      return reply({owner,copies})
    }
    if(url==='/api/backups'&&method==='POST'){
      const bytes=await receive(req,fileLimit+28)
      if(bytes.length<29)invalid(400)
      if(!db.prepare('SELECT id FROM users WHERE id=? AND active=1').get(owner))invalid(401)
      db.exec('BEGIN IMMEDIATE')
      try{
        const result=db.prepare('INSERT INTO backups(owner,created,payload) VALUES(?,?,?)').run(owner,new Date().toISOString(),bytes)
        db.prepare('DELETE FROM backups WHERE owner=? AND id NOT IN (SELECT id FROM backups WHERE owner=? ORDER BY id DESC LIMIT 5)').run(owner,owner)
        db.exec('COMMIT')
        return reply({id:result.lastInsertRowid})
      }catch(e){db.exec('ROLLBACK');throw e}
    }
    const match=/^\/api\/backups\/(\d{1,16})$/.exec(url)
    if(method==='GET'&&match){
      const item=db.prepare('SELECT payload FROM backups WHERE owner=? AND id=?').get(owner,match[1])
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
