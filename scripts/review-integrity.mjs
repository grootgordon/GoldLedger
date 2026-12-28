import {unzipSync,zipSync} from 'fflate'
import {sha} from './online-source.mjs'

const same=(a,b)=>a instanceof Uint8Array&&b instanceof Uint8Array&&a.length===b.length&&
  Buffer.from(a.buffer,a.byteOffset,a.byteLength).equals(b)

// All expected names and contents originate in the local build, never in the received ZIP.
export function review(folder,artifacts,readme,version){
  if(!/^\d+\.\d+\.\d+-rc\.\d+$/.test(version)||folder!=='GoldLedger-'+version+'-review')
    throw Error('交付版本不符')
  const manifest={product:'GoldLedger',version,scope:'仅供隔离验收',artifacts:{}}
  const files=Object.create(null)
  const checks=[]
  const include=(name,data)=>{
    if(!/^[A-Za-z0-9_-]+(?:\.[a-z]+)?$/.test(name)||Object.hasOwn(files,folder+'/'+name))
      throw Error('交付包文件名重复或无效')
    files[folder+'/'+name]=[data,{level:0,mtime:new Date(2000,0,1)}]
    checks.push(sha(data)+'  '+name)
  }
  const expected=['GoldLedger-server.zip','GoldLedger-iOS-development-source.zip','GoldLedger-Android-native-unsigned.apk',
    'GoldLedger-macOS-universal.zip','GoldLedger-Windows-x64.zip','GoldLedger-Windows-arm64.zip']
  if(artifacts.size!==expected.length)throw Error('平台文件数量不符')
  for(const name of expected){
    const item=artifacts.get(name)
    if(!item||!item.bytes.length||item.info.bytes!==item.bytes.length||sha(item.bytes)!==item.info.sha256)
      throw Error('平台文件与本机清单不符')
    manifest.artifacts[name]=item.info
    include(name,item.bytes)
  }
  include('README.md',readme)
  include('manifest.json',Buffer.from(JSON.stringify(manifest,null,2)+'\n'))
  include('SHA256SUMS',Buffer.from(checks.join('\n')+'\n'))
  const name=folder+'.zip'
  const zip=zipSync(files,{level:0})
  const checksum=Buffer.from(sha(zip)+'  '+name+'\n')

  function verify(received,sidecar){
    if(!same(checksum,sidecar))throw Error('外部校验清单与本机构建不一致')
    // Byte equality first. Do not parse paths, sizes or compressed data from an unknown archive.
    if(!same(zip,received))throw Error('交付包与本机构建不一致')
    const seen=new Set()
    const payload=unzipSync(received,{filter:entry=>{
      const data=files[entry.name]?.[0]
      if(!data||seen.has(entry.name)||entry.compression!==0||entry.originalSize!==data.length)
        throw Error('交付包内文件名、数量或大小不符')
      seen.add(entry.name)
      return true
    }})
    if(seen.size!==9||Object.keys(payload).length!==9)throw Error('交付包有缺项')
    for(const [path,[original]] of Object.entries(files))
      if(!same(payload[path],original))throw Error('交付包内文件内容不符')
    const lines=Buffer.from(payload[folder+'/SHA256SUMS']).toString().trimEnd().split('\n')
    if(lines.length!==8)throw Error('内部校验清单有缺项')
    for(const [i,filename] of [...expected,'README.md','manifest.json'].entries())
      if(lines[i]!==sha(payload[folder+'/'+filename])+'  '+filename)throw Error('内部校验失败')
    return {files:seen.size,sha256:sha(received)}
  }
  return {name,zip,checksum,verify}
}
