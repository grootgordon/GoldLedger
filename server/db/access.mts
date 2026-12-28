import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { isDeepStrictEqual } from 'node:util'

export type Dict = Record<string, unknown>
export type Sql = ((query: string, ...values: unknown[]) => Promise<Dict[]>) & {
  reporting?:boolean,workflow?:boolean,facts?:boolean,originals?:boolean,snapshot?:boolean
  readEntries?:()=>Promise<{document:unknown}[]>
}
export type RequestHead=Pick<IncomingMessage,'method'|'url'|'headers'>
export type OnlineDB = {
  online?: boolean
  originals?: boolean
  legacy?: boolean
  rows: Sql
  transaction<T>(fn:(sql:Sql)=>Promise<T>):Promise<T>
  readTransaction?<T>(fn:(sql:Sql)=>Promise<T>):Promise<T>
  access?: boolean
  receipts?: boolean
  facts?: boolean
  workflow?: boolean
  cancellations?: boolean
}
export type Role = 'owner'|'editor'|'viewer'|'legacy'
export type Actor = { id:number, username:string, role:Role, paired:boolean }
type Read = (limit?:number)=>Promise<unknown>
type Outcome = {handled:true, response:unknown} | {handled:false, authorize:(sql:Sql)=>Promise<Actor>}

export function reject(status:number):never {
  throw Object.assign(Error('request rejected'),{status})
}

export function object(data:unknown):Dict {
  if(!data || typeof data!=='object' || Array.isArray(data))reject(400)
  return data as Dict
}

function username(name:unknown):string {
  if(typeof name!=='string'||!/^[-_.\p{L}\p{N}]{1,48}$/u.test(name))reject(400)
  return name
}

function password(value:unknown):string {
  if(typeof value!=='string'||value.length<12||value.length>256||!value.trim())reject(400)
  return value
}

function role(value:unknown,invitation=false):Role {
  if(value==='viewer'||value==='editor'||(!invitation&&value==='owner'))return value
  reject(400)
}

function identifier(id:unknown):number {
  if(typeof id!=='number'||!Number.isInteger(id)||id<=0||id>2147483647)reject(400)
  return id
}

function device(value:unknown):string {
  if(value===undefined)return 'Web'
  if(typeof value!=='string'||!['Android','iOS','macOS','Windows','Web'].includes(value))reject(400)
  return value
}

const digest=(s:string)=>createHash('sha256').update(s).digest()
const fallback=randomBytes(16)
let activeHashes=0
async function derive(secret:string,salt:Buffer) {
  if(activeHashes>=2)reject(429)
  activeHashes++
  try {
    return await new Promise<Buffer>((resolve,reject)=>{
      scrypt(secret,salt,32,{N:131072,r:8,p:1,maxmem:192*1024*1024},(err,bytes)=>{
        if(err)reject(err)
        else resolve(bytes)
      })
    })
  } finally {
    activeHashes--
  }
}

async function verifyPassword(record:Dict|undefined,secret:string) {
  const candidate=await derive(secret,Buffer.isBuffer(record?.salt)?record.salt:fallback)
  if(!record?.enabled || record.paired || !Buffer.isBuffer(record.verifier) ||
     record.verifier.length!==candidate.length || !timingSafeEqual(candidate,record.verifier))reject(401)
}

function parseActor(data?:Dict):Actor {
  if(!data||!Number.isInteger(data.id)||typeof data.username!=='string'||
      !['viewer','editor','owner','legacy'].includes(String(data.role)))reject(401)
  return {id:Number(data.id),username:data.username,role:data.role as Role,paired:data.paired===true}
}

// Serialize changes to authentication state in this tenant. No hashing, network
// reads or ledger work is done under this lock.
async function authLock(sql:Sql) {
  await sql('SELECT 1 AS locked FROM pg_advisory_xact_lock(714530,hashtext(current_schema()::text))')
}

async function audit(sql:Sql,action:string,actor:number|null,subject:number|null) {
  await sql('INSERT INTO security_events(action,actor_id,subject_id) VALUES(?,?,?)',action,actor,subject)
}

async function forgetSessions(sql:Sql,field:'owner'|'digest'|'expired',value?:number|Buffer) {
  const where={owner:'operator_id=?',digest:'digest=?',expired:'expires<=now()'}[field]
  await sql(`WITH expired AS (DELETE FROM sessions WHERE ${where} RETURNING digest)
    DELETE FROM device_sessions d USING expired s WHERE d.digest=s.digest`,
    ...(field==='expired'?[]:[value]))
}

async function revokePrivileges(sql:Sql,id:number) {
  await forgetSessions(sql,'owner',id)
  await sql('DELETE FROM device_invites WHERE operator_id=? OR issued_by=?',id,id)
}

async function startSession(sql:Sql,actor:Actor,platform:string,access:boolean) {
  const token=randomBytes(32).toString('hex')
  const hash=digest(token)
  if(access)await forgetSessions(sql,'expired')
  else await sql('DELETE FROM sessions WHERE expires<=now()')
  await sql("INSERT INTO sessions(digest,operator_id,expires) VALUES(?,?,now()+interval '30 days')",hash,actor.id)
  if(access){
    await sql('INSERT INTO device_sessions(digest,device) VALUES(?,?)',hash,platform)
    await audit(sql,'login',actor.id,actor.id)
  }
  return {token}
}

function throttle() {
  const attempts=new Map<string,{until:number,count:number}>()
  function attempt(key:string,max=8) {
    const now=Date.now()
    for(const [name,bucket] of attempts)if(bucket.until<=now)attempts.delete(name)
    const bucket=attempts.get(key)??{count:0,until:now+60000}
    if(bucket.count>=max||(!attempts.has(key)&&attempts.size>=4096))reject(429)
    bucket.count++
    attempts.set(key,bucket)
  }
  return {attempt,clear:(key:string)=>attempts.delete(key)}
}

async function createOperator(sql:Sql,name:string,salt:Buffer,verifier:Buffer,
                              grant:Role|null,paired=false,issuer:number|null=null) {
  const [user]=await sql(`INSERT INTO operators(username,salt,verifier) VALUES(?,?,?)
    ON CONFLICT DO NOTHING RETURNING id`,name,salt,verifier)
  if(!user)reject(409)
  const id=identifier(user.id)
  if(grant){
    await sql('INSERT INTO operator_access(operator_id,role,paired) VALUES(?,?,?)',id,grant,paired)
    await audit(sql,'create.'+grant,issuer,id)
  }
  return {id}
}

async function administer(db:OnlineDB,url:string,method:string,read:Read) {
  const access=!!db.access
  if(url==='/api/admin/operators'&&method==='GET'){
    const users=await db.rows(access?`
      SELECT o.id,o.username,o.enabled,a.role,a.paired FROM operators o
      JOIN operator_access a ON a.operator_id=o.id ORDER BY o.id`:
      'SELECT id,username,enabled FROM operators ORDER BY id')
    return access?{users,roles:true}:{users}
  }
  if(access&&url==='/api/admin/audit'&&method==='GET'){
    return {events:await db.rows(`SELECT id,actor_id AS actor,subject_id AS subject,action,recorded
      FROM security_events ORDER BY id DESC LIMIT 100`)}
  }
  if(method!=='POST')reject(404)
  const data=object(await read())
  if(url==='/api/admin/operators'){
    const name=username(data.username)
    const grant=access?role(data.role??'viewer'):null
    const salt=randomBytes(16)
    const verifier=await derive(password(data.password),salt)
    return db.transaction(async sql=>{
      await authLock(sql)
      return createOperator(sql,name,salt,verifier,grant)
    })
  }
  const reset=access&&url==='/api/admin/reset'
  const changeRole=access&&url==='/api/admin/role'
  if(!reset&&!changeRole&&url!=='/api/admin/access')reject(404)
  const id=identifier(data.id)
  const salt=randomBytes(16)
  const replacement=reset?await derive(password(data.password),salt):null
  return db.transaction(async sql=>{
    await authLock(sql)
    const [target]=await sql(access?`SELECT o.id,a.role,a.paired FROM operators o
      JOIN operator_access a ON o.id=a.operator_id WHERE o.id=? FOR UPDATE OF o,a`:
      'SELECT id FROM operators WHERE id=? FOR UPDATE',id)
    if(!target)reject(404)
    let action:string
    if(changeRole){
      const grant=role(data.role,target.paired===true)
      await sql('UPDATE operator_access SET role=? WHERE operator_id=?',grant,id)
      action='role.'+grant
    }else if(reset){
      if(target.paired)reject(403)
      await sql('UPDATE operators SET salt=?,verifier=? WHERE id=?',salt,replacement,id)
      action='reset'
    }else{
      if(typeof data.enabled!=='boolean')reject(400)
      await sql('UPDATE operators SET enabled=? WHERE id=?',data.enabled,id)
      action=data.enabled?'enable':'disable'
    }
    if(access){
      await revokePrivileges(sql,id)
      await audit(sql,action,null,id)
    }else await sql('DELETE FROM sessions WHERE operator_id=?',id)
    return {ok:true}
  })
}

export function checkWriteAccess(actor:Actor,command:Dict) {
  if(actor.role==='viewer')reject(403)
  if(actor.role==='editor'&&!['directory','create','payment','attach'].includes(String(command.action)))reject(403)
}

// Only the purchase wire-transfer format contains free-form account details.
// Preserve the stored document and receipt. Project them for the current role
// after every read, replay and write (including a previously privileged actor).
function limitedRow(row:Dict) {
  if(row.t!==0||!Array.isArray(row.pays)||!row.pays.length)return row
  const pays=row.pays.map((payment:Dict)=>{
    if(payment.method)return payment
    const {amount,by,time,files}=payment
    return {amount,by,time,files}
  })
  return {...row,pays}
}

export function visibleResult(actor:Actor,value:Dict|null):Dict|null {
  if(!value||actor.role==='owner'||actor.role==='legacy')return value
  if(value.summary)value={...value,summary:visibleResult(actor,value.summary as Dict)}
  if(value.result)return {...value,result:visibleResult(actor,value.result as Dict)}
  if(value.row)return {...value,row:limitedRow(value.row as Dict)}
  if(Array.isArray(value.rows))return {...value,rows:value.rows.map(limitedRow)}
  return value
}

// Compare the complete prior directory while holding the same lock as the write.
// An editor may add a single new party but may not change even a hidden old slot.
export async function checkAppend(sql:Sql,actor:Actor,command:Dict) {
  if(actor.role!=='editor'||command.action!=='directory')return
  const [book]=await sql('SELECT directory,opening,revision FROM company_book WHERE id=1 FOR UPDATE')
  if(book.revision!==command.revision)reject(409)
  const old=object(book.directory)
  const next=object(command.directory)
  const names=old.names as unknown[]
  const n=names.length
  for(const key of ['names','profiles','links']){
    const list=next[key]
    if(!Array.isArray(list)||list.length!==n+1||!isDeepStrictEqual(list.slice(0,n),old[key]))reject(403)
  }
  if(!(next.names as unknown[])[n]||!isDeepStrictEqual(next.labels,old.labels)||
      !isDeepStrictEqual(next.archived,old.archived)||
      !isDeepStrictEqual(command.opening,[...book.opening as unknown[],0]))reject(403)
  const profile=(next.profiles as Dict[])[n]
  const order=Array.isArray(old.cardOrder)&&profile?.stock?[...old.cardOrder,n]:old.cardOrder
  if(!isDeepStrictEqual(next.cardOrder,order))reject(403)
}

export function accessControl(db:OnlineDB,adminKey:string) {
  const access=!!db.access
  const limits=throttle()
  const adminDigest=digest(adminKey)
  function inviteDigest(value:unknown) {
    if(typeof value!=='string'||!/^\d{10}$/.test(value))reject(400)
    return createHmac('sha256',adminKey).update('device-invite:'+value).digest()
  }

  async function login(input:Dict) {
    const name=username(input.username),secret=password(input.password),platform=device(input.device)
    const key='login:'+name
    limits.attempt(key)
    const [record]=await db.rows(access?`
      SELECT o.salt,o.verifier,o.enabled,a.paired FROM operators o
      JOIN operator_access a ON o.id=a.operator_id WHERE o.username=?`:
      'SELECT salt,verifier,enabled FROM operators WHERE username=?',name)
    await verifyPassword(record,secret)
    const result=await db.transaction(async sql=>{
      await authLock(sql)
      const [current]=await sql(access?`
        SELECT o.id,o.username,a.role,a.paired FROM operators o JOIN operator_access a ON o.id=a.operator_id
        WHERE o.username=? AND o.enabled AND o.verifier=? AND NOT a.paired FOR SHARE`:
        "SELECT id,username,'legacy' AS role FROM operators WHERE username=? AND enabled AND verifier=? FOR SHARE",
        name,record.verifier)
      return startSession(sql,parseActor(current),platform,access)
    })
    limits.clear(key)
    return result
  }

  async function join(input:Dict) {
    const hash=inviteDigest(input.code),platform=device(input.device)
    limits.attempt('join',30)
    return db.transaction(async sql=>{
      await authLock(sql)
      const [invitation]=await sql(`DELETE FROM device_invites
        WHERE digest=? AND expires>clock_timestamp() RETURNING operator_id,issued_by`,hash)
      if(!invitation)reject(401)
      const [entry]=await sql(`SELECT o.id,o.username,a.role,a.paired FROM operators o
        JOIN operator_access a ON a.operator_id=o.id
        JOIN operators m ON m.id=?
        JOIN operator_access ma ON ma.operator_id=m.id
        WHERE o.id=? AND o.enabled AND a.paired AND m.enabled AND ma.role='owner'
        FOR SHARE OF o,a,m,ma`,invitation.issued_by,invitation.operator_id)
      const actor=parseActor(entry)
      await forgetSessions(sql,'owner',actor.id)
      await audit(sql,'join',actor.id,actor.id)
      return startSession(sql,actor,platform,true)
    })
  }

  async function invite(sql:Sql,actor:Actor,input:Dict) {
    if(actor.role!=='owner')reject(403)
    const name=username(input.username)
    const grant=role(input.role??'viewer',true)
    if(input.renew!==undefined&&typeof input.renew!=='boolean')reject(400)
    limits.attempt('invite:'+actor.id,20)
    const [record]=await sql(`SELECT o.id,o.enabled,a.role,a.paired FROM operators o
      JOIN operator_access a ON a.operator_id=o.id WHERE o.username=? FOR UPDATE`,name)
    let id:number
    if(input.renew===true){
      if(!record?.enabled||!record.paired||grant!==record.role)reject(409)
      id=identifier(record.id)
    }else{
      if(record)reject(409)
      const created=await createOperator(sql,name,randomBytes(16),randomBytes(32),grant,true,actor.id)
      id=created.id
    }
    await sql('DELETE FROM device_invites WHERE expires<=now() OR operator_id=?',id)
    const code=String(randomInt(10000000000)).padStart(10,'0')
    const [ticket]=await sql(`INSERT INTO device_invites(digest,operator_id,issued_by)
      VALUES(?,?,?) RETURNING expires`,inviteDigest(code),id,actor.id)
    await audit(sql,'invite.'+grant,actor.id,id)
    return {code,expires:ticket.expires}
  }

  return async function route(req:RequestHead,read:Read):Promise<Outcome> {
    const {url='',method=''}=req
    const respond=(response:unknown):Outcome=>({handled:true,response})
    if(!adminKey)reject(401)
    if(url==='/api/config'&&method==='GET'){
      return respond({online:true,backups:false,protocol:2,...(access?{access:true}:{})})
    }
    if(method==='POST'&&url==='/api/login')return respond(await login(object(await read())))
    if(access&&method==='POST'&&url==='/api/join')return respond(await join(object(await read())))
    const auth=req.headers.authorization
    if(!auth?.startsWith('Bearer '))reject(401)
    const hash=digest(auth.slice(7))
    if(url.startsWith('/api/admin/')){
      if(!timingSafeEqual(hash,adminDigest))reject(401)
      return respond(await administer(db,url,method,read))
    }
    if(!/^Bearer [a-f0-9]{64}$/.test(auth))reject(401)

    const authorize=async(sql:Sql):Promise<Actor>=>{
      const [op]=await sql(access?`
        SELECT o.id,o.username,a.role,a.paired FROM operators o
        JOIN operator_access a ON a.operator_id=o.id
        JOIN sessions s ON s.operator_id=o.id
        JOIN device_sessions d ON d.digest=s.digest
        WHERE s.digest=? AND s.expires>clock_timestamp() AND o.enabled FOR SHARE OF o,a,s`:`
        SELECT o.id,o.username,'legacy' AS role FROM operators o
        JOIN sessions s ON o.id=s.operator_id
        WHERE s.digest=? AND s.expires>clock_timestamp() AND o.enabled FOR SHARE`,hash)
      return parseActor(op)
    }
    if(url==='/api/logout'&&method==='POST'){
      await db.transaction(async sql=>{
        await authLock(sql)
        if(!access)return sql('DELETE FROM sessions WHERE digest=?',hash)
        const [session]=await sql('SELECT operator_id FROM sessions WHERE digest=?',hash)
        if(!session)return
        await forgetSessions(sql,'digest',hash)
        const id=identifier(session.operator_id)
        await audit(sql,'logout',id,id)
      })
      return respond({ok:true})
    }
    if(access&&method==='GET'&&url==='/api/devices'){
      return respond(await db.transaction(async sql=>{
        const actor=await authorize(sql)
        const devices=await sql(`SELECT d.id,o.username,a.role,d.device,d.created,s.expires,
          s.digest=? AS current FROM device_sessions d JOIN sessions s ON s.digest=d.digest
          JOIN operators o ON o.id=s.operator_id JOIN operator_access a ON a.operator_id=o.id
          WHERE s.expires>clock_timestamp() AND o.enabled AND (o.id=? OR ?::boolean)
          ORDER BY d.id DESC`,hash,actor.id,actor.role==='owner')
        return {devices}
      }))
    }
    if(access&&method==='POST'&&['/api/invitations','/api/invitations/cancel','/api/devices/revoke','/api/password'].includes(url)){
      const previous=await authorize(db.rows)
      const input=object(await read())
      let passwordChange:{old:unknown,salt:Buffer,verifier:Buffer}|undefined
      if(url==='/api/password'){
        if(previous.paired)reject(403)
        const old=password(input.password),next=password(input.nextPassword)
        if(old===next)reject(400)
        limits.attempt('password:'+previous.id,5)
        const [record]=await db.rows('SELECT salt,verifier,enabled FROM operators WHERE id=?',previous.id)
        try{await verifyPassword(record,old)}catch(error){
          if((error as {status?:number}).status===401)reject(403)
          throw error
        }
        const salt=randomBytes(16)
        passwordChange={old:record.verifier,salt,verifier:await derive(next,salt)}
      }
      return respond(await db.transaction(async sql=>{
        await authLock(sql)
        const actor=await authorize(sql)
        if(url==='/api/invitations')return invite(sql,actor,input)
        if(url==='/api/invitations/cancel'){
          if(actor.role!=='owner')reject(403)
          const [revoked]=await sql(`DELETE FROM device_invites
            WHERE digest=? AND issued_by=? RETURNING operator_id`,inviteDigest(input.code),actor.id)
          if(!revoked)reject(404)
          await audit(sql,'cancel',actor.id,identifier(revoked.operator_id))
          return {ok:true}
        }
        if(url==='/api/devices/revoke'){
          const [target]=await sql(`SELECT s.digest,s.operator_id,a.role FROM device_sessions d
            JOIN sessions s ON s.digest=d.digest JOIN operator_access a ON a.operator_id=s.operator_id
            WHERE d.id=? AND s.digest<>? FOR UPDATE OF s`,identifier(input.id),hash)
          if(!target)reject(404)
          const id=identifier(target.operator_id)
          if(id!==actor.id&&(actor.role!=='owner'||target.role==='owner'))reject(403)
          if(!Buffer.isBuffer(target.digest))reject(500)
          await forgetSessions(sql,'digest',target.digest)
          await sql('DELETE FROM device_invites WHERE operator_id=?',id)
          await audit(sql,'revoke',actor.id,id)
          return {ok:true}
        }
        if(!passwordChange||actor.paired||actor.id!==previous.id)reject(403)
        const [changed]=await sql('UPDATE operators SET salt=?,verifier=? WHERE id=? AND verifier=? RETURNING id',
          passwordChange.salt,passwordChange.verifier,actor.id,passwordChange.old)
        if(!changed)reject(401)
        await revokePrivileges(sql,actor.id)
        await audit(sql,'password',actor.id,actor.id)
        return {ok:true}
      }))
    }
    return {handled:false,authorize}
  }
}
