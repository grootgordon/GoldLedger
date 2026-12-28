import {execFileSync} from 'node:child_process'
import {existsSync,lstatSync,mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {archive,catalog,regularFile,root,sha,sources} from './online-source.mjs'

export function deliverables(source){
  if(process.env.GOLD_SERVICE_ORIGIN||process.env.GOLD_DESKTOP||process.env.GOLD_ONLINE)
    throw Error('公开源码包必须从未预填服务地址和客户端类型的环境构建')
  const work=mkdtempSync(join(tmpdir(),'gl-prepare-'))
  try{
    const folder=join(work,'GoldLedgerOnline')
    const run=script=>execFileSync(process.execPath,[script,folder],{stdio:'inherit',cwd:root})
    run('native/apple/Scripts/prepare-ios.cjs')
    if(process.platform==='darwin')run('native/apple/Tests/project.cjs')
    const ios=new Map()
    const project='GoldLedgerOnline.xcodeproj/'
    const icons='Resources/Assets.xcassets/'
    const iosFiles=['LICENSE','README.md','Resources/iOS.plist','Resources/PrivacyInfo.xcprivacy',
      'Tests/UITests/LoginTests.swift',project+'project.pbxproj',project+'xcshareddata/xcschemes/GoldLedgerOnline.xcscheme',
      icons+'Contents.json',icons+'AppIcon.appiconset/Contents.json',icons+'AppIcon.appiconset/AppIcon-512@2x.png',
      ...catalog.files.filter(p=>p.startsWith('native/apple/Sources/')&&p.endsWith('.swift')).map(p=>p.slice(13))]
    for(const path of iosFiles)ios.set(path,regularFile(folder,path))
    const artifacts=new Map([
      ['GoldLedger-server.zip',archive('GoldLedger',source)],
      ['GoldLedger-iOS-development-source.zip',archive('GoldLedgerOnline',ios)],
      ['使用说明.md',Buffer.from('# 黄金账户企业联网版 · '+catalog.version+'\n\n'+
        '仅供隔离验收。核对交付来源与校验值后，将 GoldLedger-server.zip 解压到新目录。\n\n'+
        '进入 GoldLedger，打开 docs/online.md 和 docs/online-acceptance.md。部署前阅读 docs/deployment.md。'+
        '已有账本先看 docs/upgrade.md。独立 iOS 文件是源码工程，需用完整 Xcode 编译和检查。\n')]
    ])
    const checks=[...artifacts].map(([name,bytes])=>sha(bytes)+'  '+name).join('\n')+'\n'
    artifacts.set('SHA256SUMS',Buffer.from(checks))
    return artifacts
  }finally{rmSync(work,{recursive:true,force:true})}
}

if(import.meta.main){
  process.chdir(root)
  if(existsSync('.git'))execFileSync(process.execPath,['scripts/privacy.mjs'],{stdio:'inherit'})
  const source=sources()
  mkdirSync('dist',{recursive:true})
  if(!lstatSync('dist').isDirectory())throw Error('请在项目的 dist 目录生成交付物')
  const stage=mkdtempSync(join(root,'dist','.source-'))
  try{
    const artifacts=deliverables(source)
    for(const [name,data] of artifacts)writeFileSync(join(stage,name),data,{flag:'wx'})
    for(const name of artifacts.keys())renameSync(join(stage,name),join('dist',name))
    console.log('已核对 '+source.size+' 个联网源文件和独立 iOS 工程，版本 '+catalog.version)
  }finally{rmSync(stage,{recursive:true,force:true})}
}
