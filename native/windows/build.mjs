import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,mkdirSync,readdirSync,existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {homedir,tmpdir} from 'node:os'
import {zipSync} from 'fflate'
import {serviceOrigin} from '../../src/remote.mjs'

const here=fileURLToPath(new URL('.',import.meta.url))
const root=resolve(here,'../..')
process.chdir(root)
const output='dist/native/windows'
mkdirSync(output,{recursive:true})
const project='native/windows/App/GoldLedger.Native.csproj'
const preset=process.env.GOLD_SERVICE_ORIGIN||''
if(preset&&serviceOrigin(preset)!==preset)throw Error('预填地址必须是规范化的 HTTPS 源地址')
const obj='native/windows/App/obj'
mkdirSync(obj,{recursive:true})
const packaged=!process.argv.includes('--framework-dependent')
const selected=process.argv.find(v=>v.startsWith('--arch='))?.slice(7)
if(selected&&!['x64','arm64'].includes(selected))throw Error('请指定 x64 或 arm64')
const arches=selected?[selected]:['x64','arm64']
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const temp=mkdtempSync(join(tmpdir(),'gl-windows-'))
const dotnet=(...args)=>execFileSync('dotnet',args,{env:{...process.env,
  DOTNET_NOLOGO:'1',DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_GENERATE_ASPNET_CERTIFICATE:'false'},
  stdio:'inherit'})

// Use the reviewed launcher image as a PNG-encoded Windows icon.
function icon(){
  const png=readFileSync('android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png')
  const size=png.readUInt32BE(16)
  if(size!==192||png.readUInt32BE(20)!==size)throw Error('应用图标尺寸异常')
  const data=Buffer.alloc(22)
  data.writeUInt16LE(1,2)
  data.writeUInt16LE(1,4)
  data[6]=data[7]=size
  data.writeUInt16LE(1,10)
  data.writeUInt16LE(32,12)
  data.writeUInt32LE(png.length,14)
  data.writeUInt32LE(22,18)
  writeFileSync(join(obj,'GoldLedger.ico'),Buffer.concat([data,png]))
}

function checkExe(bytes,architecture){
  const pe=bytes.readUInt32LE(0x3c)
  if(bytes.subarray(0,2).toString()!=='MZ'||bytes.readUInt32LE(pe)!==0x4550||
    bytes.readUInt16LE(pe+4)!==({x64:0x8664,arm64:0xaa64})[architecture]||bytes.readUInt16LE(pe+92)!==2)
    throw Error('Windows 可执行文件架构或子系统不符')
  for(const text of [homedir(),root,temp]){
    if(text.length>=5&&(bytes.includes(Buffer.from(text))||bytes.includes(Buffer.from(text,'utf16le'))))
      throw Error('产物包含本地路径，停止打包')
  }
}

function licenseFiles(arch){
  const assets=JSON.parse(readFileSync(join(obj,'project.assets.json')))
  const folders=Object.keys(assets.packageFolders)
  const files={}
  const frameworks=Object.values(assets.project.frameworks)
  const requested=frameworks.flatMap(f=>f.downloadDependencies||[])
  const sources=packaged?['microsoft.netcore.app.runtime','microsoft.windowsdesktop.app.runtime']:['microsoft.netcore.app.host']
  for(const source of sources){
    const id=source+'.win-'+arch
    const request=requested.find(d=>d.name.toLowerCase()===id)
    const version=request?.version?.match(/\d+\.\d+\.\d+/)?.[0]
    const folder=folders.map(base=>join(base,id)).find(f=>existsSync(f))
    if(!folder)throw Error('未找到运行组件许可 '+id)
    const versions=readdirSync(folder).filter(n=>n.startsWith('10.'))
    const chosen=version||(versions.length===1?versions[0]:null)
    if(!chosen)throw Error('需要核对运行库版本')
    const path=join(folder,chosen)
    const names=readdirSync(path).filter(n=>/^(license|third-party-notices)(\.txt|\.md)?$/i.test(n))
    if(!names.length)throw Error('缺少第三方许可 '+id)
    for(const name of names)files['licenses/'+id+'/'+name]=readFileSync(join(path,name))
  }
  return files
}

try{
  icon()
  for(const arch of arches){
    const directory=join(temp,arch)
    dotnet('publish',project,'--configuration','Release','--runtime','win-'+arch,
      '-p:GoldLedgerOrigin='+preset,
      '--self-contained',String(packaged),'-p:PublishSingleFile=true',
      '-p:IncludeNativeLibrariesForSelfExtract=true','-p:EnableCompressionInSingleFile='+packaged,
      '--output',directory,'--verbosity','quiet')
    const files=licenseFiles(arch)
    const binary=readFileSync(join(directory,'GoldLedger.Native.exe'))
    checkExe(binary,arch)
    files['GoldLedger.exe']=binary
    files['LICENSE.txt']=readFileSync('LICENSE')
    files['使用说明.txt']=Buffer.from('\ufeff黄金账户 · 联网版 1.0.0 RC 2\r\n\r\n'+
      (packaged?'此包包含所需的 .NET 桌面运行库。':'需要对应架构的 .NET 10 桌面运行库。')+
      '\r\n本地验收包，没有发行签名。请核对交付来源与校验值，仅用模拟账本验收。\r\n'+
      '解压后运行 GoldLedger.exe，填写管理员提供的 HTTPS 域名。请勿借用其他人的密码。\r\n'+
      '支持加入码和密码登录。在共用电脑上请勿保持登录，离开前退出。\r\n'+
      'Ctrl+N 记一笔，F5 核对最新账本，Esc 返回。字号可在窗口右上角调整。\r\n'+
      '结果不确定时请先核对，不要重录。导出文件没有加密，请妥善保管。\r\n')
    const zip=zipSync(files,{level:packaged?0:6})
    const filename='GoldLedger-Windows-'+arch+(packaged?'':'-runtime-required')+'.zip'
    writeFileSync(join(output,filename),zip)
    writeFileSync(join(output,filename+'.sha256'),sha(zip)+'  '+filename+'\n')
    console.log('已核对 Windows '+arch+' 图形程序和许可')
  }
}finally{
  rmSync(temp,{recursive:true})
}
