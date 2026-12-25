import {DatabaseSync} from 'node:sqlite'
import {createServer} from 'node:http'
import {createHash,timingSafeEqual} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileLimit} from '../src/portable.mjs'

const hash=s=>createHash('sha256').update(s).digest()
const invalid=status=>{throw Object.assign(Error('request rejected'),{status})}
const asset=/^\/(?:index\.html|(?:native|book14|overview|date-picker|views15|tags15|entry14|transfer|ledger14)\.js|licenses\/(?:AGPL-3.0-only|pinyin-pro)\.txt)$/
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
    CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY CHECK(id=1),content TEXT NOT NULL);`)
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
    if(url.startsWith('/api/admin/')){
      if(!timingSafeEqual(hash(token),hash(adminKey)))invalid(401)
      if(method==='GET'&&url==='/api/admin/overview'){
        const users=db.prepare('SELECT u.id,u.active,count(b.id) AS copies FROM users u LEFT JOIN backups b ON u.id=b.owner GROUP BY u.id ORDER BY u.id DESC').all()
        return reply({config:getConfig(),users})
      }
      if(method==='POST'&&url==='/api/admin/config'){
        const content=settings(await json(req))
        db.prepare('INSERT OR REPLACE INTO config VALUES(1,?)').run(JSON.stringify(content))
        return reply(content)
      }
      if(method==='POST'&&url==='/api/admin/users'){
        const data=await json(req)
        if(typeof data?.token!=='string'||!/^[a-f0-9]{64}$/.test(data.token))invalid(400)
        const result=db.prepare('INSERT OR IGNORE INTO users(auth) VALUES(?)').run(hash(data.token))
        if(!result.changes)invalid(409)
        return reply({id:result.lastInsertRowid})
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
