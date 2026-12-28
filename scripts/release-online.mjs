// Build a local acceptance bundle from freshly built, explicitly named artifacts.
// No debug APK, service credentials, emulator state, symbol files, or screen captures.
import {lstatSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {unzipSync} from 'fflate'
import {deliverables} from './package-online.mjs'
import {review} from './review-integrity.mjs'
import {catalog,root,sha,sources} from './online-source.mjs'
import {verifyBuild} from './native-review.mjs'

process.chdir(root)
const verifyOnly=process.argv[2]==='--verify'
if(process.argv.length!==(verifyOnly?3:2))throw Error('只接受 --verify 或不带参数')
const source=sources()
const artifacts=new Map()
const read=name=>{
  let file='dist'
  for(const part of name.split('/')){
    if(lstatSync(file).isSymbolicLink())throw Error('交付物不得通过符号链接读取')
    file=join(file,part)
  }
  const info=lstatSync(file)
  if(!info.isFile()||info.size===0||info.size>180*1024*1024)throw Error('交付物类型或大小不符合要求')
  return readFileSync(file)
}
function add(name,kind,folder=''){
  const path=folder?('native/'+folder+'/'+name):name
  const bytes=read(path)
  const info={kind,bytes:bytes.length,sha256:sha(bytes)}
  if(folder)info.sourceSha256=verifyBuild(read(path+'.build.json'),folder,name,source,bytes)
  if(folder==='windows'){
    if(read(path+'.sha256').toString().split(/\s/)[0]!==info.sha256)throw Error('请核对 Windows 侧校验值')
    const exe=unzipSync(bytes,{filter:f=>f.name==='GoldLedger.exe'&&f.originalSize<180*1024*1024})['GoldLedger.exe']
    if(!exe||exe.length<15*1024*1024)throw Error('需要自包含桌面程序')
    const pe=Buffer.from(exe.buffer,exe.byteOffset,exe.byteLength)
    if(pe.readUInt16LE(pe.readUInt32LE(60)+4)!==(name.includes('arm64')?0xaa64:0x8664))
      throw Error('Windows 处理器架构不符')
  }
  if(folder==='android'){
    const files=[]
    unzipSync(bytes,{filter:item=>{files.push(item.name);return false}})
    if(!files.includes('AndroidManifest.xml')||!files.includes('classes.dex')||
        files.some(path=>/\.(rsa|dsa|ec)$/i.test(path)||path.includes('/www/')))throw Error('请核对原生未签名 APK')
  }
  if(folder==='apple'){
    const path='GoldLedgerOnline.app/Contents/MacOS/GoldLedgerOnline'
    const exe=unzipSync(bytes,{filter:f=>f.name===path&&f.originalSize<90*1024*1024})[path]
    if(!exe||exe.length<32)throw Error('请核对 macOS 通用包')
    const fat=Buffer.from(exe.buffer,exe.byteOffset,exe.byteLength)
    const archs=new Set([fat.readUInt32BE(8),fat.readUInt32BE(28)])
    if(fat.readUInt32BE(0)!==0xcafebabe||fat.readUInt32BE(4)!==2||
      !archs.has(0x1000007)||!archs.has(0x100000c))throw Error('macOS 通用包架构不完整')
  }
  artifacts.set(name,{info,bytes})
}
add('GoldLedger-server.zip','联网源码、部署、测试和迁移')
add('GoldLedger-iOS-development-source.zip','iOS 原生工程，需用 Xcode 编译和签名')
add('GoldLedger-Android-native-unsigned.apk','Android 未签名正式配置，签发前不可安装','android')
add('GoldLedger-macOS-universal.zip','macOS Intel 和 Apple 芯片，本地临时签名','apple')
for(const arch of ['x64','arm64'])add('GoldLedger-Windows-'+arch+'.zip','Windows 自包含，未作发行签名','windows')
for(const [file,expected] of deliverables(source)){
  const actual=artifacts.get(file)?.bytes??read(file)
  if(!actual.equals(expected))throw Error('源码、iOS 工程或校验文件与当前项目不一致')
}
const bundle=review('GoldLedger-'+catalog.version+'-review',artifacts,source.get('docs/ready-check.md'),catalog.version)
const {name,zip,checksum}=bundle
if(!verifyOnly){
  const stage=mkdtempSync('dist/.rc-')
  try{
    writeFileSync(join(stage,name),zip,{flag:'wx'})
    writeFileSync(join(stage,name+'.sha256'),checksum,{flag:'wx'})
    for(const file of [name,name+'.sha256'])renameSync(join(stage,file),join('dist',file))
  }finally{rmSync(stage,{recursive:true,force:true})}
}
const checked=bundle.verify(read(name),read(name+'.sha256'))
console.log((verifyOnly?'已复核':'已生成并复核')+'本机验收包 '+name+'，共 '+checked.files+' 项，SHA-256 '+checked.sha256)
