const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync,readdirSync}=require('node:fs')
const {randomBytes}=require('node:crypto')
const {execFile}=require('node:child_process')
const {promisify}=require('node:util')
const {Client}=require('pg')
const {postgresDatabase}=require('../server/database.mjs')
const {ledgerSchema,execute,snapshot}=require('../server/ledger.mjs')

const read=path=>readFileSync(path,'utf8')
test('Prisma 配置、现有账表和每份迁移都禁止外键',()=>{
  const schema=read('prisma/schema.prisma').replace(/\/\/.*$/gm,'')
  assert.match(schema,/datasource\s+db\s*\{[^}]*relationMode\s*=\s*"prisma"/)
  const files=readdirSync('prisma/migrations',{recursive:true}).filter(path=>path.endsWith('.sql'))
  assert.ok(files.includes('0001_baseline/migration.sql'))
  for(const sql of [ledgerSchema,read('server/database.mjs'),...files.map(path=>read('prisma/migrations/'+path))]){
    assert.doesNotMatch(sql.replace(/\/\*[\s\S]*?\*\//g,' ').replace(/--[^\n]*/g,' '),/\b(?:REFERENCES|FOREIGN\s+KEY)\b/i)
  }
})

// Only point the migration CLI at randomly named schemas in the explicit test DB.
async function migrate(schema,...args){
  const {PGHOST,PGPORT,PGUSER,PGPASSWORD,PGDATABASE}=process.env
  assert.ok(PGHOST&&PGUSER&&PGDATABASE,'请显式指定隔离测试库 PGHOST、PGUSER、PGDATABASE')
  assert.match(schema,/^gl_test_[0-9a-f]{16}$/)
  const url=new URL('postgresql://localhost')
  url.username=PGUSER
  if(PGPASSWORD)url.password=PGPASSWORD
  if(PGHOST.startsWith('/'))url.searchParams.set('host',PGHOST)
  else url.hostname=PGHOST
  url.port=PGPORT||'5432'
  url.pathname='/'+encodeURIComponent(PGDATABASE)
  url.searchParams.set('schema',schema)
  await promisify(execFile)(process.execPath,[require('node:path').resolve('node_modules/prisma',require('prisma/package.json').bin.prisma),'migrate',...args],{
    env:{...process.env,GOLD_MIGRATION_URL:url.href,CHECKPOINT_DISABLE:'1'},timeout:60000
  })
}

test('Prisma Migrate 空库重放、旧库接管、偏差拒绝、回滚与原版回读',{skip:!process.env.GOLD_PG_TEST},async t=>{
  const {deploy}=require('../dist/server/db/deploy.js')
  const {verifyBaseline,checkReferences}=require('../dist/server/db/verify.js')
  const {openPilot}=require('../dist/server/db/pilot.js')
  assert.ok(process.env.PGHOST&&process.env.PGUSER&&process.env.PGDATABASE,'必须显式指定隔离测试库')
  const admin=new Client()
  await admin.connect()
  const names=[]
  const databases=new Set()
  t.after(async()=>{
    try{
      for(const db of databases)await db.close()
      for(const name of names)await admin.query('DROP SCHEMA '+name+' CASCADE')
    }finally{await admin.end()}
  })
  for(let i=0;i<2;i++){
    const name='gl_test_'+randomBytes(8).toString('hex')
    await admin.query('CREATE SCHEMA '+name)
    names.push(name)
  }
  const [fresh,old]=names
  const basic='gl_test_'+randomBytes(8).toString('hex')
  await admin.query('CREATE SCHEMA '+basic)
  names.push(basic)
  await admin.query('SET search_path TO '+basic)
  await admin.query(ledgerSchema)
  await deploy(fresh,'init')
  await assert.rejects(deploy(fresh,'init'),/空 schema/)
  await deploy(fresh,'upgrade')
  await migrate(fresh,'diff','--from-config-datasource','--to-schema','prisma/schema.prisma','--exit-code')
  await checkReferences(admin,fresh)
  assert.equal((await admin.query('SELECT * FROM '+fresh+'.company_book')).rowCount,1)
  const reopen=async()=>{
    const db=await postgresDatabase({options:'-c search_path='+old})
    databases.add(db)
    return db
  }
  const legacy=await reopen()
  await assert.rejects(openPilot({},old),{code:'42P01'})
  await admin.query('SET search_path TO '+old)
  await admin.query("INSERT INTO operators(username,salt,verifier) VALUES('测试甲',$1,$2)",[randomBytes(16),randomBytes(32)])
  const actor={id:1,username:'测试甲'}
  const write=(db,cmd)=>db.transaction(sql=>execute(sql,actor,cmd))
  const readBook=db=>db.transaction(sql=>snapshot(sql,actor.username))
  const dir={names:['合成甲'],profiles:[{type:'公司',stock:true}],archived:[],labels:[],links:[[]]}
  await write(legacy,{action:'directory',revision:0,directory:dir,opening:[4000]})
  const {row}=await write(legacy,{action:'create',revision:1,t:2,a:0,b:0,w:17,d:'2026-01-02'})
  const proof={type:'存料单',src:'相册',bytes:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}
  const attach={action:'attach',revision:2,reference:row.id,payment:-1,files:[proof]}
  await write(legacy,attach)
  const before=await readBook(legacy)
  const bytes=Buffer.from(proof.bytes.split(',')[1],'base64')
  assert.deepEqual(before.balances,[4017])
  await legacy.close()
  databases.delete(legacy)
  for(const sql of ['ALTER TABLE originals ADD COLUMN unexpected text','DROP INDEX session_owner',
    'ALTER TABLE operators ALTER COLUMN enabled DROP DEFAULT','DELETE FROM company_book',
    'CREATE TABLE unexpected(id int)','UPDATE company_book SET revision=0',
    'DELETE FROM originals','DELETE FROM operators',"UPDATE company_book SET balances='[999]'",
    "UPDATE entries SET document=jsonb_set(document,'{b}','8')",
    "UPDATE originals SET payload=decode('02','hex')"]){
    await admin.query('BEGIN')
    try{
      await admin.query(sql)
      await assert.rejects(verifyBaseline(admin,old,basic),/未知|结构|初始行|无效关联|重算结存/)
    }finally{await admin.query('ROLLBACK')}
  }
  assert.equal((await admin.query("SELECT to_regclass('_prisma_migrations') AS name")).rows[0].name,null)
  await verifyBaseline(admin,old,basic)
  await admin.query('BEGIN')
  await admin.query('UPDATE company_book SET entries=entries')
  await assert.rejects(deploy(old,'adopt'),{code:'55P03'})
  await admin.query('ROLLBACK')
  await admin.query('ALTER TABLE operators ADD COLUMN drift boolean')
  await assert.rejects(deploy(old,'adopt'),/结构/)
  await admin.query('ALTER TABLE operators DROP COLUMN drift')
  assert.equal((await deploy(old,'check')).version,0)
  await deploy(old,'adopt')
  await assert.rejects(deploy(old,'adopt'),/模式/)
  // Simulate an interruption after registration, before deployment.
  await migrate(basic,'resolve','--applied','0001_baseline')
  assert.equal((await deploy(basic,'check')).version,1)
  await deploy(basic,'upgrade')
  const digest=randomBytes(32)
  await admin.query("INSERT INTO sessions VALUES($1,1,now()+interval '1 hour')",[digest])
  await admin.query("INSERT INTO device_sessions(digest,device) VALUES($1,'Web')",[digest])
  await deploy(old,'recover')
  assert.equal((await admin.query('SELECT 1 FROM device_sessions')).rowCount,0)
  assert.deepEqual((await admin.query('SELECT role,paired FROM operator_access')).rows,[{role:'legacy',paired:false}])
  assert.equal((await admin.query('SELECT 1 FROM sessions')).rowCount,0)
  await verifyBaseline(admin,old,fresh,true)
  const db=await openPilot({},old)
  databases.add(db)
  assert.deepEqual(await readBook(db),before)
  assert.deepEqual((await db.rows('SELECT payload FROM originals'))[0].payload,bytes)
  await assert.rejects(db.transaction(async sql=>{
    await execute(sql,actor,{...attach,revision:3})
    throw Error('模拟提交前中断')
  }),/模拟提交前中断/)
  assert.deepEqual(await readBook(db),before)
  assert.equal((await db.rows('SELECT asset FROM originals')).length,1)
  const result=await write(db,{revision:3,action:'void',reason:'模拟作废',reference:row.id})
  assert.deepEqual(result.balances,[4000])
  await db.close()
  databases.delete(db)
  const fallback=await reopen()
  const after=await readBook(fallback)
  assert.deepEqual(after.rows,[result.row])
  assert.equal(after.revision,4)
  assert.deepEqual(after.balances,[4000])
  assert.deepEqual((await fallback.rows('SELECT payload FROM originals'))[0].payload,bytes)
  assert.deepEqual((await fallback.rows('SELECT action FROM ledger_events ORDER BY revision')).map(r=>r.action),
    ['directory','create','attach','void'])
  await verifyBaseline(admin,old,fresh,true)
})
