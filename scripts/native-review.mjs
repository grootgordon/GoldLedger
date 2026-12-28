// Local build metadata links the reviewed source to an output. It is not a release signature.
import {execFileSync} from 'node:child_process'
import {lstatSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {catalog,root,sha,sources} from './online-source.mjs'

const targets={
  android:{command:['bash','native/android/build.sh','release'],names:['GoldLedger-Android-native-unsigned.apk']},
  windows:{command:[process.execPath,'native/windows/build.mjs'],names:['GoldLedger-Windows-x64.zip','GoldLedger-Windows-arm64.zip']},
  apple:{command:['bash','native/apple/build.sh','macos'],names:['GoldLedger-macOS-universal.zip']}
}

function target(folder){
  if(!Object.hasOwn(targets,folder))throw Error('未知原生构建类型')
  return targets[folder]
}

export function nativeSource(folder,files){
  target(folder)
  const selected=[]
  for(const [name,data] of files){
    const common=name==='LICENSE'||name==='scripts/native-review.mjs'
    const component=name.startsWith('native/'+folder+'/')&&!/\.(?:md|gitignore)$/.test(name)
    const external=folder==='windows' ? name==='src/remote.mjs'||name.startsWith('android/app/src/main/res/mipmap-') :
      folder==='apple' ? name.startsWith('ios/App/App/Assets.xcassets/') :
      name.startsWith('android/gradle/')||name==='android/gradlew'
    if(common||component||external)selected.push([name,sha(data)])
  }
  if(selected.length<3)throw Error('缺少原生构建输入')
  return sha(JSON.stringify(selected.sort(([a],[b])=>a<b?-1:a>b?1:0)))
}
export function buildNote(folder,name,input,artifact,preset){
  if(!target(folder).names.includes(name))throw Error('交付名称与构建类型不一致')
  return JSON.stringify({version:catalog.version,folder,name,
    source:input,artifact:sha(artifact),prefilled:Boolean(preset)})+'\n'
}
export function verifyBuild(note,folder,name,files,artifact){
  const digest=nativeSource(folder,files)
  if(String(note)!==buildNote(folder,name,digest,artifact,false))
    throw Error('程序、源码或预填选项与公开验收构建不符，请重新构建 '+name)
  return digest
}

function build(folder,arch){
  process.chdir(root)
  const {command,names}=target(folder)
  if(arch && (folder!=='windows'||!/^--arch=(?:x64|arm64)$/.test(arch)))throw Error('构建选项不支持')
  if(process.env.GOLD_ONLINE||process.env.GOLD_DESKTOP)throw Error('请使用独立原生构建环境')
  let dir=root
  for(const part of ['dist','native',folder]){
    dir=join(dir,part)
    mkdirSync(dir,{recursive:true})
    if(!lstatSync(dir).isDirectory())throw Error('原生目录不允许符号链接')
  }
  const input=nativeSource(folder,sources())
  const [program,...args]=command
  if(arch)args.push(arch)
  execFileSync(program,args,{stdio:'inherit'})
  if(nativeSource(folder,sources())!==input)throw Error('构建时源文件已变动，请重新构建')
  for(const name of names){
    if(arch&&!name.endsWith('-'+arch.slice(7)+'.zip'))continue
    const file=join(dir,name)
    const info=lstatSync(file)
    if(!info.isFile()||!info.size||info.size>180*1024*1024)throw Error('原生文件不符合要求')
    const note=buildNote(folder,name,input,readFileSync(file),process.env.GOLD_SERVICE_ORIGIN)
    const temp=join(dir,'.note-'+randomBytes(12).toString('hex'))
    writeFileSync(temp,note,{flag:'wx',mode:0o600})
    renameSync(temp,file+'.build.json')
  }
}
if(import.meta.main){
  if(process.argv.length>4)throw Error('请核对原生构建参数')
  build(process.argv[2],process.argv[3])
}
