const {test}=require('node:test')
const assert=require('node:assert/strict')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {mkdtempSync,mkdirSync,rmSync,writeFileSync,symlinkSync,readdirSync,readFileSync}=require('node:fs')
const {unzipSync}=require('fflate')
const {archive,catalog,checkedPath,regularFile,root,sources}=require('../scripts/online-source.mjs')

test('交付清单可独立重建，包含全部登记迁移、原生实现、完整联调入口和恢复工具',()=>{
  const files=sources()
  const present=path=>assert.ok(files.has(path),'缺少 '+path)
  for(const path of ['.dockerignore','deploy/Dockerfile','deploy/compose.yaml','deploy/backup.mjs',
    'scripts/runtime-modules.mjs','server/http/submission.mts','server/ops/archiver.mts',
    'native/android/build.sh','native/apple/build.sh','native/windows/build.mjs',
    'docs/online-production.md','docs/ready-check.md','tests/compose.sh','tests/sync.cjs',
    'docs/demo.md','docs/adr/frozen.sha256','scripts/review-integrity.mjs'])present(path)
  const required=['server/db','server/http','server/ops','src/enterprise','deploy','demo','tests','native/apple/Sources',
    'native/windows/App','native/windows/Core','native/android/src','docs/adr','docs/tasks','prisma/migrations']
  for(const dir of required){
    const items=readdirSync(join(root,dir),{withFileTypes:true,recursive:true})
    for(const item of items){
      if(!item.isFile()||!/\.(?:cs|csproj|xaml|swift|xml|java|ts|mts|mjs|js|css|html|cjs|sh|md|sql|toml|caddy|yaml|yml)$/.test(item.name))continue
      const path=join(item.parentPath,item.name).slice(root.length+1).replaceAll('\\','/')
      if(path.split('/').some(s=>['obj','bin','build','generated'].includes(s)))continue
      // Do not echo an unexpected, potentially private filename into a CI report.
      assert.ok(files.has(path),'源文件未登记，请在本地复核清单')
    }
  }
  const scripts=JSON.parse(files.get('package.json')).scripts
  assert.equal(scripts['android:online'],'node scripts/native-review.mjs android')
  assert.match(scripts['ios:online'],/native\/apple\/build\.sh ios-project/)
  assert.equal(scripts['windows:online'],'node scripts/native-review.mjs windows')
  assert.equal(scripts['macos:online'],'node scripts/native-review.mjs apple')
  assert.doesNotMatch(files.get('scripts/mobile-online.sh').toString(),/cap sync|GOLD_ONLINE/)
  assert.doesNotMatch(files.get('scripts/desktop.sh').toString(),/go build|GOLD_DESKTOP/)
  assert.equal(new Set(catalog.files).size+1,files.size)
  assert.ok(!catalog.files.includes('README.md'))
  assert.match(files.get('README.md').toString(),/docs\/online-acceptance\.md/)
  assert.deepEqual(catalog.files,[...catalog.files].sort())
  assert.equal(files.get('package-lock.json').compare(readFileSync('package-lock.json')),0)
})

test('拒绝越界、备份、临时目录及软链接，未登记的附件无法进入压缩包',t=>{
  for(const name of ['','/private/x','../file','native/../x','server//foo','deploy\\item','C:/abc','admin.pem',
    'config/.env.local','scripts/.git/x','a/private/item','dist/b.js','keys/release.jks','backup.sql','account.sqlite',
    'native/android/local.properties','screen.zip','native/windows/App/obj/item.cs','log.csv','server/generated/lib.js'])
    assert.throws(()=>checkedPath(name))
  const base=mkdtempSync(join(tmpdir(),'gl-bundle-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  mkdirSync(join(base,'src'))
  writeFileSync(join(base,'src/one.js'),'hello')
  writeFileSync(join(base,'src/extra.js'),'unlisted')
  if(process.platform!=='win32'){
    symlinkSync('src',join(base,'link'))
    symlinkSync('extra.js',join(base,'src/link.js'))
    assert.throws(()=>regularFile(base,'link/one.js'),/符号链接/)
    assert.throws(()=>regularFile(base,'src/link.js'),/符号链接/)
  }
  assert.throws(()=>regularFile(base,'src/missing.js'))
  const files=new Map([['src/one.js',regularFile(base,'src/one.js')]])
  const one=archive('GoldLedger',files)
  assert.deepEqual(one,archive('GoldLedger',files))
  assert.deepEqual(Object.keys(unzipSync(one)),['GoldLedger/src/one.js'])
  const sql='prisma/migrations/0001_baseline/migration.sql'
  const approved=archive('GoldLedger',new Map([[sql,Buffer.from('SELECT 1')]]))
  assert.deepEqual(Object.keys(unzipSync(approved)),['GoldLedger/'+sql])
  assert.throws(()=>archive('GoldLedger',new Map([['backup.sql',Buffer.alloc(0)]])))
  assert.throws(()=>archive('../target',files))
})

test('解压副本缺迁移或资源与审定内容不符时打包中止',t=>{
  const {dirname}=require('node:path')
  const folder=mkdtempSync(join(tmpdir(),'gl-source-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const approved=sources()
  const latest=catalog.files.filter(path=>path.endsWith('/migration.sql')).at(-1)
  for(const [name,data] of approved){
    if(name===latest)continue
    const path=join(folder,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,data)
  }
  assert.throws(()=>sources(folder),{code:'ENOENT'})
  mkdirSync(dirname(join(folder,latest)),{recursive:true})
  writeFileSync(join(folder,latest),approved.get(latest))
  assert.equal(sources(folder).size,approved.size)
  const asset=Object.keys(catalog.binary).find(name=>name.endsWith('.png'))
  writeFileSync(join(folder,asset),Buffer.from([0]))
  assert.throws(()=>sources(folder),/资源/)
})

test('联网源码包内的 Markdown 资料都能从解压后的目录打开',()=>{
  const {posix}=require('node:path')
  const files=sources()
  for(const [name,data] of files){
    if(!name.endsWith('.md'))continue
    for(const [,target] of data.toString().matchAll(/(?<!!)\[[^[\]\n]+\]\(([^()\s]+)\)/g)){
      if(/^(#|https?:|mailto:)/.test(target))continue
      const file=posix.join(posix.dirname(name),decodeURIComponent(target.split('#')[0]))
      const directory=file.replace(/\/$/,'')+'/'
      assert.ok(files.has(file)||[...files.keys()].some(key=>key.startsWith(directory)),
        '解压后有本地资料链接不可用，请复核 '+name)
    }
  }
})

test('验收程序必须与原生源码、版本、构建类型相符且没有预填地址',()=>{
  const {nativeSource,buildNote,verifyBuild}=require('../scripts/native-review.mjs')
  for(const [folder,name] of [
    ['android','GoldLedger-Android-native-unsigned.apk'],
    ['windows','GoldLedger-Windows-arm64.zip'],['windows','GoldLedger-Windows-x64.zip'],
    ['apple','GoldLedger-macOS-universal.zip']]){
    const files=sources()
    const data=Buffer.from('synthetic')
    const before=nativeSource(folder,files)
    const build=buildNote(folder,name,before,data)
    assert.equal(verifyBuild(build,folder,name,files,data),before)
    const preset=buildNote(folder,name,before,data,'https://ledger.example.org')
    assert.ok(!preset.includes('example.org'))
    assert.throws(()=>verifyBuild(preset,folder,name,files,data))
    assert.throws(()=>verifyBuild(build,folder,name,files,Buffer.from('altered')))
    files.set('native/'+folder+'/README.md',Buffer.from('说明'))
    assert.equal(verifyBuild(build,folder,name,files,data),before)
    const changed=[...files.keys()].find(f=>f.startsWith('native/'+folder+'/')&&/\.(swift|java|cs)$/.test(f))
    assert.ok(changed)
    files.set(changed,Buffer.from('changed'))
    assert.throws(()=>verifyBuild(build,folder,name,files,data))
  }
})

test('解压后无 Git 和依赖也能复核交付文件，不读上级仓库，不代替提交检查',t=>{
  const {spawnSync}=require('node:child_process')
  const {dirname}=require('node:path')
  const parent=mkdtempSync(join(tmpdir(),'gl-standalone-'))
  t.after(()=>rmSync(parent,{recursive:true,force:true}))
  const folder=join(parent,'GoldLedger')
  const delivered=sources()
  for(const [name,data] of delivered){
    const path=join(folder,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,data)
  }
  const marker='gh'+'p_'+'z'.repeat(30)
  writeFileSync(join(parent,'outside.txt'),marker)
  const run=(...args)=>{
    const result=spawnSync(process.execPath,['scripts/privacy.mjs',...args],{
      cwd:folder,encoding:'utf8',env:{PATH:'',SystemRoot:process.env.SystemRoot}})
    const output=result.stdout+result.stderr
    assert.ok(!output.includes(marker)&&!output.includes(parent)&&!output.includes('outside.txt'))
    return {status:result.status,summary:output.includes('仅检查交付清单中的源码和说明')}
  }
  assert.deepEqual(run(),{status:0,summary:true})
  assert.notEqual(run('README.md').status,0)
  for(const file of ['README.md','docs/demo.md']){
    writeFileSync(join(folder,file),marker)
    assert.equal(run().status,1)
    writeFileSync(join(folder,file),delivered.get(file))
  }
  const readme=join(folder,'README.md')
  for(const invalid of ['  ',Buffer.concat([Buffer.from([0]),Buffer.from(marker)]),Buffer.from([0xfe,0xfd])]){
    writeFileSync(readme,invalid)
    assert.equal(run().status,2)
  }
  writeFileSync(readme,delivered.get('README.md'))
  if(process.platform!=='win32'){
    rmSync(readme)
    symlinkSync('../outside.txt',readme)
    assert.notEqual(run().status,0)
    rmSync(readme)
    writeFileSync(readme,delivered.get('README.md'))
  }
  assert.equal(run().status,0)
  rmSync(join(folder,'docs/adr/frozen.sha256'))
  assert.notEqual(run().status,0)
})
