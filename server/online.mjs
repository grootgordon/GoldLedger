import {createHash,randomBytes,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {snapshot,execute} from './ledger.mjs'

const reject=status=>{throw Object.assign(Error('request rejected'),{status})}
const digest=value=>createHash('sha256').update(value).digest()
const derive=promisify(scrypt)
const fallback=randomBytes(16)
let hashing=0
async function verifier(password,salt){
  if(hashing>=2)reject(429)
  hashing++
  try{return await derive(password,salt,32,{N:131072,r:8,p:1,maxmem:192*1024*1024})}
  finally{hashing--}
}
function credentials(input){
  const {username,password}=input||{}
  if(typeof username!=='string'||!/^[-_.\p{L}\p{N}]{1,48}$/u.test(username)||
    typeof password!=='string'||password.length<12||password.length>256||!password.trim())reject(400)
  return {username,password}
}
async function administer(db,path,method,read){
  if(path==='/api/admin/operators'&&method==='GET'){
    return {users:await db.rows('SELECT id,username,enabled FROM operators ORDER BY id')}
  }
  if(method!=='POST')reject(404)
  const input=await read()
  if(path==='/api/admin/operators'){
    const {username,password}=credentials(input),salt=randomBytes(16)
    const [user]=await db.rows(`INSERT INTO operators(username,salt,verifier) VALUES(?,?,?)
      ON CONFLICT DO NOTHING RETURNING id`,username,salt,await verifier(password,salt))
    if(!user)reject(409)
    return user
  }
  if(path==='/api/admin/access'){
    if(!Number.isSafeInteger(input?.id)||typeof input.enabled!=='boolean')reject(400)
    return db.transaction(async sql=>{
      const changed=await sql('UPDATE operators SET enabled=? WHERE id=? RETURNING id',input.enabled,input.id)
      if(!changed.length)reject(404)
      await sql('DELETE FROM sessions WHERE operator_id=?',input.id)
      return {ok:true}
    })
  }
  reject(404)
}
export function onlineRoutes(db,adminKey){
  // Bound unauthenticated work even when the reverse proxy is absent.
  const attempts=new Map()
  async function login(read){
    const {username,password}=credentials(await read())
    const now=Date.now()
    for(const [key,value] of attempts)if(value.until<=now)attempts.delete(key)
    const bucket=attempts.get(username)||{count:0,until:now+60000}
    if(bucket.count>=8||attempts.size>=4096)reject(429)
    attempts.set(username,bucket);bucket.count++
    const [op]=await db.rows('SELECT * FROM operators WHERE username=?',username)
    const candidate=await verifier(password,op?.salt||fallback)
    if(!op?.enabled||!timingSafeEqual(candidate,op.verifier))reject(401)
    attempts.delete(username)
    const token=randomBytes(32).toString('hex')
    await db.transaction(async sql=>{
      const [current]=await sql('SELECT id FROM operators WHERE id=? AND enabled AND verifier=? FOR SHARE',op.id,op.verifier)
      if(!current)reject(401)
      await sql('DELETE FROM sessions WHERE expires<=now()')
      await sql(`INSERT INTO sessions VALUES(?,?,now()+interval '30 days')`,digest(token),op.id)
    })
    return {token}
  }
  return async(req,read)=>{
    const {method,url}=req
    if(!adminKey)reject(401)
    if(url==='/api/config'&&method==='GET')return {online:true,backups:false,protocol:2}
    if(url==='/api/login'&&method==='POST')return login(read)
    const auth=req.headers.authorization
    if(!auth?.startsWith('Bearer '))reject(401)
    const hash=digest(auth.slice(7))
    if(url.startsWith('/api/admin/')){
      if(!timingSafeEqual(hash,digest(adminKey)))reject(401)
      return administer(db,url,method,read)
    }
    if(url==='/api/logout'&&method==='POST'){
      await db.rows('DELETE FROM sessions WHERE digest=?',hash)
      return {ok:true}
    }
    const command=method==='POST'&&url==='/api/ledger'
    const image=method==='GET'&&/^\/api\/originals\/([0-9a-f]{32})$/.exec(url)
    const authorize=async sql=>{
      const [op]=await sql(`SELECT o.id,o.username FROM operators o JOIN sessions s ON o.id=s.operator_id
        WHERE s.digest=? AND s.expires>now() AND o.enabled FOR SHARE`,hash)
      if(!op)reject(401)
      return op
    }
    // Never reserve a database connection or a book lock while receiving images.
    if(command)await authorize(db.rows)
    const input=command?await read(32*1024*1024):null
    return db.transaction(async sql=>{
      const op=await authorize(sql)
      if(command)return execute(sql,op,input)
      if(method==='GET'&&url==='/api/ledger')return snapshot(sql,op.username)
      if(method==='GET'&&url==='/api/revision')return (await sql('SELECT revision FROM company_book WHERE id=1'))[0]
      if(image){
        const [file]=await sql('SELECT mime,payload FROM originals WHERE asset=?',image[1])
        if(!file)reject(404)
        return {bytes:'data:'+file.mime+';base64,'+file.payload.toString('base64')}
      }
      reject(404)
    })
  }
}
