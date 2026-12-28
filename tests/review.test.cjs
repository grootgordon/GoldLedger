const {test}=require('node:test')
const assert=require('node:assert/strict')
const {unzipSync,zipSync}=require('fflate')
const {review}=require('../scripts/review-integrity.mjs')
const {sha}=require('../scripts/online-source.mjs')

const version='1.0.0-rc.2',folder='GoldLedger-'+version+'-review',readme=Buffer.from('测试说明\n')
const names=['GoldLedger-server.zip','GoldLedger-iOS-development-source.zip','GoldLedger-Android-native-unsigned.apk',
  'GoldLedger-macOS-universal.zip','GoldLedger-Windows-x64.zip','GoldLedger-Windows-arm64.zip']
function files(){
  return new Map(names.map((name,index)=>{
    const data=Buffer.from('示例'+index)
    return [name,{info:{kind:'测试',bytes:data.length,sha256:sha(data)},bytes:data}]
  }))
}
const build=()=>review(folder,files(),readme,version)

test('验收包可用本地可信输入重复生成，六项制品与说明、清单、校验文件都要一致',()=>{
  const first=build(),next=build()
  assert.equal(first.name,folder+'.zip')
  assert.deepEqual(first.verify(next.zip,next.checksum),{files:9,sha256:sha(next.zip)})
  assert.equal(next.checksum.toString(),sha(next.zip)+'  '+first.name+'\n')
  const contents=unzipSync(first.zip)
  const manifest=JSON.parse(Buffer.from(contents[folder+'/manifest.json']))
  assert.deepEqual(Object.keys(manifest.artifacts),names)
  for(const name of names)assert.equal(sha(contents[folder+'/'+name]),manifest.artifacts[name].sha256)
  assert.equal(manifest.version,version)
  assert.equal(Buffer.from(contents[folder+'/SHA256SUMS']).toString().trim().split('\n').length,8)
})

test('外层字节、目录、重复名或内层被替换，即使重做摘要也拒绝',()=>{
  const {verify,name,zip,checksum}=build()
  const rewrite=value=>Buffer.from(sha(value)+'  '+name+'\n')
  const reject=value=>{
    assert.throws(()=>verify(value,checksum),/交付包与本机/)
    assert.throws(()=>verify(value,rewrite(value)),/外部校验/)
  }
  reject(zip.subarray(0,zip.length-1))
  reject(Buffer.concat([zip,Buffer.from('多余内容')]))
  const changed=Buffer.from(zip)
  changed[52]^=1
  reject(changed)
  assert.throws(()=>verify(zip,Buffer.from(checksum.toString().trim())),/外部校验/)
  for(const edit of [
    items=>{delete items[folder+'/'+names[4]]},
    items=>{items[folder+'/EXTRA']=Buffer.from('新增')},
    items=>{items[folder+'/'+names[0]]=Buffer.from('替换')},
    items=>{items[folder+'/manifest.json']=Buffer.from('{}')},
    items=>{items[folder+'/SHA256SUMS']=Buffer.alloc(0)}
  ]){
    const items=unzipSync(zip)
    edit(items)
    reject(zipSync(items,{level:0,mtime:new Date(2000,0,1)}))
  }
  const duplicate=Buffer.from(zip)
  const before=Buffer.from('manifest.json'),after=Buffer.from('SHA256SUMS___')
  assert.equal(before.length,after.length)
  // Give a synthetic entry the same name twice in both the local and central directories.
  const extra=unzipSync(duplicate)
  extra[folder+'/'+after.toString()]=Buffer.from('模拟')
  const repeated=Buffer.from(zipSync(extra,{level:0}))
  for(let i=repeated.indexOf(after);i>=0;i=repeated.indexOf(after,i+before.length))before.copy(repeated,i)
  reject(repeated)
})

test('源文件缺项、架构名称混用、记录长度和交付版本不符均停止封包',()=>{
  const bundle=files()
  assert.throws(()=>review(folder,bundle,readme,'1.0.0-rc.1'),/版本/)
  bundle.delete(names[5])
  assert.throws(()=>review(folder,bundle,readme,version),/数量/)
  bundle.set('未审查',bundle.get(names[4]))
  assert.throws(()=>review(folder,bundle,readme,version),/平台文件/)
  const copy=files()
  copy.get(names[1]).info.bytes++
  assert.throws(()=>review(folder,copy,readme,version),/平台文件/)
})
