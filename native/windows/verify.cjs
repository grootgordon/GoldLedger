const {test}=require('node:test')
const assert=require('node:assert/strict')
const {spawn}=require('node:child_process')
const {tenant,proof}=require('../../tests/tenant.cjs')

test('Windows 原生客户端核心代码与独立 PostgreSQL 双向联调',async t=>{
  const lab=await tenant(t)
  const {username,password,token}=await lab.account()
  await lab.api('logout',token,{})
  const child=spawn('dotnet',['run','--project','native/windows/Checks','--configuration','Release','--','--postgres'],{
    stdio:['pipe','pipe','pipe'],timeout:120000,env:{...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1'}
  })
  const seen=new Set()
  const codes=new Set()
  function errors(data){
    for(const code of data.toString().match(/\b(?:(?:NU|CS|NETSDK|MSB)\d{4}|LedgerError|JsonException|TimeoutException|HttpRequestException)\b/g)||[])codes.add(code)
  }
  child.stdout.on('data',data=>{
    errors(data)
    for(const line of data.toString().split(/\r?\n/))if([
      '金额、日期、权限、输入和七类记账通过',
      '核对标识、迟到响应和会话恢复通过',
      '真实服务与 Windows 网络代码联调通过，58 张单、66 次变动'
    ].includes(line))seen.add(line)
  })
  child.stderr.on('data',errors)
  child.stdin.end(JSON.stringify({username,password,origin:lab.origin(),png:proof.bytes.split(',')[1]}))
  const code=await new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',resolve)
  })
  for(const message of seen)t.diagnostic(message)
  assert.equal(code,0,'Windows 客户端检查未完成，请在隔离目录运行 Checks '+[...codes].join(' '))
  const [state]=(await lab.admin.query('SELECT entries,revision FROM company_book')).rows
  assert.deepEqual(state,{entries:58,revision:66})
})
