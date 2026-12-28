// Run after npm run package:online. Compare archive bytes without extracting untrusted paths.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {unzipSync}=require('fflate')
const {archive,sha,sources}=require('../scripts/online-source.mjs')

test('交付压缩包的路径、检查值、原生独立工程和全部源码与当前构建一致',()=>{
  const files=sources()
  const sums=readFileSync('dist/SHA256SUMS','utf8').trim().split('\n')
  const expected=['GoldLedger-server.zip','GoldLedger-iOS-development-source.zip','使用说明.md']
  assert.equal(sums.length,expected.length)
  const [server,ios]=expected.map((name,i)=>{
    const data=readFileSync('dist/'+name)
    assert.equal(sums[i],sha(data)+'  '+name)
    return data
  })
  assert.equal(sha(server),sha(archive('GoldLedger',files)))
  const bundle=unzipSync(server)
  assert.equal(Object.keys(bundle).length,files.size)
  for(const [path,data] of files)assert.equal(sha(bundle['GoldLedger/'+path]),sha(data),path)
  const app=unzipSync(ios)
  const pbx='GoldLedgerOnline/GoldLedgerOnline.xcodeproj/project.pbxproj'
  assert.doesNotMatch(Buffer.from(app[pbx]).toString(),/\.\.\//)
  for(const name of Object.keys(app)){
    assert.ok(name.startsWith('GoldLedgerOnline/')&&!name.includes('..')&&!name.includes('xcuserdata'))
  }
  for(const path of files.keys()){
    if(path.startsWith('native/apple/Sources/')&&path.endsWith('.swift')){
      assert.equal(sha(app['GoldLedgerOnline/'+path.slice(13)]),sha(files.get(path)))
    }
  }
  assert.ok(app['GoldLedgerOnline/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'])
  assert.ok(app['GoldLedgerOnline/Tests/UITests/LoginTests.swift'])
})

test('归档镜像按实际复制清单即可加载第八版校验器及延迟依赖',async t=>{
  const {mkdtempSync,mkdirSync,copyFileSync,rmSync}=require('node:fs')
  const {basename,join,resolve}=require('node:path')
  const {pathToFileURL}=require('node:url')
  const root=mkdtempSync(resolve('dist/verify-archive-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const recipe=readFileSync('deploy/Dockerfile','utf8').split(' AS archive\n')[1].split('\nFROM ')[0]
  for(const line of recipe.split('\n').filter(s=>s.startsWith('COPY --from=build '))){
    const files=line.split(' ').slice(2)
    const target=files.pop()
    assert.match(target,/^\.\/dist\/server\/[a-z]+\/$/)
    mkdirSync(join(root,target),{recursive:true})
    for(const file of files){
      assert.match(file,/^\/app\/dist\/server\/[a-z]+\/[a-z-]+\.m?js$/)
      copyFileSync(file.slice(5),join(root,target,basename(file)))
    }
  }
  const load=path=>import(pathToFileURL(join(root,'dist/server',path)))
  await load('ops/archiver.mjs')
  await load('http/config.mjs')
  const {verifyWorkflow}=await load('db/workflow-audit.js')
  let pages=0
  await verifyWorkflow({async query(){pages++;return {rows:[],rowCount:0}}},'isolated',0)
  assert.equal(pages,3)
})
