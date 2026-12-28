const test=require('node:test')
const assert=require('node:assert/strict')
const {createServer}=require('node:http')
const {once}=require('node:events')
const {join}=require('node:path')
const {mkdtemp,rm,mkdir,writeFile,symlink}=require('node:fs/promises')
const {tmpdir}=require('node:os')

const now=1700000000
const record=[
  'goldledger_backup_age_seconds 1',
  'goldledger_backup_snapshot_timestamp_seconds '+(now-600),
  'goldledger_backup_last_success_timestamp_seconds '+(now-599),
  'goldledger_backup_bytes 1024',
  'goldledger_backup_check_failed 0',
].join('\n')+'\n'
const report=record+'goldledger_backup_job_failed 0\n'

test('归档巡检使用快照时间、成功标志和第二卷验签结果，过期、缺项及不同副本均不通过',async()=>{
  const {parseStatus,currentCopy}=await import('../deploy/health.mjs')
  const job=parseStatus(report,true),copy=parseStatus(record)
  assert.ok(currentCopy(job,copy,now))
  assert.ok(currentCopy(job,copy,now+300))
  assert.ok(!currentCopy(job,copy,now+301))
  assert.ok(!currentCopy(job,copy,now-601))
  assert.ok(!currentCopy(job,{...copy,bytes:1025},now))
  assert.ok(!currentCopy(job,{...copy,age_seconds:901},now))
  for(const text of [record,'',report+record,report.replace('bytes 1024','bytes 0'),
    report.replace('job_failed 0','job_failed 1'),report.replace('check_failed 0','check_failed 1'),
    report.replace('bytes 1024','bytes 1.5'),report.replace('age_seconds','other')])
    assert.throws(()=>parseStatus(text,true))
})

test('本机巡检区分活跃和就绪，拒绝同卷、软链接、重定向与异常内容',async t=>{
  const {probe,review}=await import('../deploy/health.mjs')
  const folder=await mkdtemp(join(tmpdir(),'gl-health-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const [local,remote]=['one','two'].map(name=>join(folder,name))
  for(const dir of [local,remote])await mkdir(dir,{mode:0o700})
  const visits=[]
  const server=createServer((req,res)=>{
    visits.push(req.url)
    if(req.method!=='GET'||req.headers.authorization||req.headers.host!=='127.0.0.1:8788'){
      res.writeHead(400).end()
      return
    }
    if(req.url==='/livez')res.end('ok\n')
    else if(req.url==='/readyz')res.writeHead(503).end('unavailable\n')
    else if(req.url==='/redirect')res.writeHead(302,{location:'/livez'}).end()
    else if(req.url==='/cut')req.socket.destroy()
    else res.end('unexpected'.repeat(50))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>new Promise(done=>server.close(done)))
  const {port}=server.address()
  for(const path of ['/redirect','/cut','/unexpected'])assert.equal(await probe(port,path),false)
  assert.deepEqual(visits,['/redirect','/cut','/unexpected'])
  const path=join(folder,'goldledger-backup.prom')
  const options={keys:folder,local,remote,text:folder,port}
  const lines=[]
  const check=async()=>{
    lines.length=0
    assert.equal(await review(options,line=>lines.push(line)),false)
    assert.ok(lines.some(line=>line.includes('服务正在响应')))
    assert.ok(lines.some(line=>line.includes('账本未就绪')))
    assert.ok(lines.some(line=>line.includes('挂载状态')))
    assert.ok(lines.every(line=>!line.includes(folder)&&!line.includes('goldledger_')))
  }
  await check()
  assert.ok(lines.some(line=>line.includes('记录不可用')))
  await writeFile(path,report,{mode:0o644})
  await check()
  assert.ok(lines.some(line=>line.includes('任务报告成功')))
  await rm(path)
  await writeFile(join(folder,'other'),report)
  await symlink('other',path)
  await check()
  assert.ok(lines.some(line=>line.includes('记录不可用')))
})
