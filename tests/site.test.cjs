const {test}=require('node:test')
const {tmpdir}=require('node:os')
const {mkdtemp,rm,readFile,readdir,stat}=require('node:fs/promises')
const {join}=require('node:path')
const {promisify}=require('node:util')
const {execFile}=require('node:child_process')
const assert=require('node:assert/strict')

test('部署密钥只在新私有目录初始化，六种用途不复用，出错不覆盖已有材料',async t=>{
  const base=await mkdtemp(join(tmpdir(),'gl-site-'))
  t.after(()=>rm(base,{recursive:true}))
  const origin='https://ledger.example.org',folder=join(base,'site')
  const run=(path,url)=>promisify(execFile)(process.execPath,['deploy/init.mjs',path,url],{timeout:12000})
  for(const candidate of ['http://ledger.example.org','https://localhost','https://127.0.0.1',
    'https://ledger.example.org/admin','https://ledger.example.org:8787','https://test@example.org'])
    await assert.rejects(run(folder,candidate))
  assert.deepEqual(await readdir(base),[])
  await assert.rejects(run('.',origin))
  const result=await run(folder,origin)
  assert.equal((await stat(folder)).mode&0o777,0o700)
  assert.equal((await stat(join(folder,'site.conf'))).mode&0o777,0o600)
  const secrets=['admin','cluster','deployer','exporter','service','metrics']
  const seen=new Map()
  for(const role of secrets){
    const path=join(folder,role),value=await readFile(path,'utf8')
    assert.equal((await stat(path)).mode&0o777,0o444)
    assert.ok(/^[a-f0-9]{64}\n$/.test(value))
    assert.equal((result.stdout+result.stderr).includes(value.trim()),false)
    seen.set(path,value)
  }
  assert.equal(new Set(seen.values()).size,secrets.length)
  await assert.rejects(run(folder,origin))
  for(const [path,expected] of seen)assert.ok((await readFile(path,'utf8'))===expected)
})

test('生产镜像上下文包含每个受审核迁移，避免用宽泛规则把本地文件复制进容器',async()=>{
  const rules=(await readFile('.dockerignore','utf8')).trim().split('\n')
  assert.equal(rules[0],'**')
  const migrations=(await readdir('prisma/migrations',{withFileTypes:true})).filter(entry=>entry.isDirectory())
  assert.equal(rules.filter(line=>line.endsWith('/migration.sql')).length,migrations.length)
  for(const {name} of migrations)assert.ok(rules.includes('!prisma/migrations/'+name+'/migration.sql'))
  for(const rule of rules.slice(1)){
    assert.match(rule,/^![a-zA-Z0-9_@.*\/-]+$/)
    assert.ok(!rule.includes('**')&&!/private|node_modules|\.env|secrets|\.key|\.log/.test(rule))
  }
  const file=await readFile('deploy/Dockerfile','utf8')
  for(const line of file.split('\n').filter(l=>/^FROM [^ ]+:/.test(l)))assert.match(line,/@sha256:[a-f0-9]{64} AS /)
})
