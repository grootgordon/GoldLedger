// Inspect the packaged app after manifest merging and Capacitor asset copying.
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,readdirSync} from 'node:fs'
import {join,relative} from 'node:path'
import assert from 'node:assert/strict'

const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT
assert(sdk,'请设置 ANDROID_HOME 或 ANDROID_SDK_ROOT')
const tools=join(sdk,'build-tools')
const aapt=readdirSync(tools).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))
  .map(v=>join(tools,v,'aapt')).find(p=>existsSync(p))
assert(aapt,'请安装 Android SDK Build Tools')
const apk=process.argv[2]||'android/app/build/outputs/apk/release/app-release-unsigned.apk'
const read=path=>readFileSync(path,'utf8')
const {appId}=JSON.parse(read('capacitor.config.json'))
const {version}=JSON.parse(read('package.json'))
const dump=(...args)=>execFileSync(aapt,['dump',...args],{encoding:'utf8'})
const badging=dump('badging',apk)
assert(badging.startsWith("package: name='"+appId+"' "),'包名与单机版不符')
assert(badging.split('\n')[0].includes("versionName='"+version+"'"),'版本与 package.json 不符')
assert(!badging.includes('application-debuggable'),'调试包不可发布')
for(const match of badging.matchAll(/^uses-permission[^:\n]*: name='([^']+)'/gm)){
  assert.equal(match[1],appId+'.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION','单机包出现额外权限')
}
const manifest=dump('xmltree',apk,'AndroidManifest.xml')
for(const key of ['allowBackup','usesCleartextTraffic']){
  assert(manifest.split('\n').some(line=>line.includes('android:'+key+'(')&&line.endsWith('=(type 0x12)0x0')),key+' 必须关闭')
}
const asset=name=>execFileSync('unzip',['-p',apk,'assets/'+name],{maxBuffer:16*1024*1024})
const config=JSON.parse(asset('capacitor.config.json'))
assert(config.loggingBehavior==='none'&&config.android.webContentsDebuggingEnabled===false&&!config.server?.url,'请核对日志、调试和启动地址')
assert(read('www/transfer.js')===read('src/transfer.js'),'请重新构建单机版')
for(const file of readdirSync('www',{recursive:true,withFileTypes:true})){
  if(!file.isFile())continue
  const path=join(file.parentPath,file.name)
  assert(asset('public/'+relative('www',path)).equals(readFileSync(path)),path+' 打包内容不一致')
}
console.log('Android 单机 release 包已核对版本、权限、备份设置和客户端资源。签名与恢复演练需另验。')
