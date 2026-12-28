// Local, disposable emulator only. Both copies are signed with a one-use
// test identity in a private temporary directory. No release signing is done.
const {execFileSync}=require('node:child_process')
const {randomBytes}=require('node:crypto')
const {mkdtempSync,rmSync,readdirSync,existsSync}=require('node:fs')
const {join,resolve}=require('node:path')
const {tmpdir}=require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const env=process.env
const app='org.goldledger.nativeapp'
const component=app+'/.MainActivity'
const current=resolve('dist/native/android/GoldLedger-Android-native-unsigned.apk')
const run=(tool,args,extra={})=>execFileSync(tool,args,{
  timeout:60000,encoding:'utf8',maxBuffer:2*1024*1024,stdio:['ignore','pipe','ignore'],
  env:{...env,...extra}
}).trim()
function check(value){if(!value)throw Error()}
function device(...args){
  return run(join(env.ANDROID_HOME,'platform-tools','adb'),['-s',env.GOLD_ANDROID_EMULATOR,...args])
}
function installed(){
  return device('shell','pm','list','packages','-u',app).split(/\r?\n/).includes('package:'+app)
}
async function locate(attribute,value){
  for(let n=0;n<4;n++){
    await delay(350)
    const tree=device('exec-out','uiautomator','dump','/dev/tty')
    const tag=tree.match(/<node [^>]*>/g)?.find(node=>node.includes('package="'+app+'"')&&
      node.includes(' '+attribute+'="'+value+'"'))
    const b=tag?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    if(!b)continue
    const [,left,top,right,bottom]=b.map(Number)
    check(right>left&&bottom>top)
    return [String(Math.floor((left+right)/2)),String(Math.floor((top+bottom)/2))]
  }
  throw Error()
}
async function tap(value){
  const point=await locate('text',value)
  device('shell','input','tap',...point)
}
function launch(){
  check(device('shell','am','start','-W','-n',component).includes('Status: ok'))
}

let step='隔离模拟器和候选文件检查'
async function main(){
  check(env.GOLD_ANDROID_TEST==='1'&&env.GOLD_ANDROID_UPGRADE==='1'&&
    /^emulator-\d+$/.test(env.GOLD_ANDROID_EMULATOR)&&env.ANDROID_HOME&&
    process.argv.length===3&&!env.GOLD_SERVICE_ORIGIN&&!env.GOLD_ANDROID_RELAY_PORT)
  check(device('shell','getprop','ro.kernel.qemu')==='1'&&!installed())
  const root=join(env.ANDROID_HOME,'build-tools')
  const build=readdirSync(root).filter(v=>/^(3[5-9]|4[0-9])\.\d+\.\d+$/.test(v)&&
    existsSync(join(root,v,'apksigner'))).sort().at(-1)
  check(build)
  const tools=join(root,build)
  const input=[resolve(process.argv[2]),current]
  for(const [i,file] of input.entries()){
    run('bash',['native/android/verify-apk.sh','release',file])
    const info=run(join(tools,'aapt'),['dump','badging',file])
    check(info.startsWith("package: name='"+app+"' versionCode='"+(i+1)+"' versionName='1.0.0-rc."+(i+1)+"'"))
  }
  process.umask(0o077)
  const work=mkdtempSync(join(tmpdir(),'gold-upgrade-'))
  let owned=false
  try{
    step='生成测试副本'
    const store=join(work,'temporary.p12')
    const once={GOLD_TEMP_PASS:randomBytes(32).toString('hex')}
    run('keytool',['-genkeypair','-alias','isolated','-dname','CN=Isolated Test','-validity','1',
      '-keyalg','RSA','-keysize','2048','-keystore',store,'-storepass:env','GOLD_TEMP_PASS','-noprompt'],once)
    const [first,second]=input.map((path,index)=>{
      const out=join(work,index+'.apk')
      run(join(tools,'apksigner'),['sign','--ks',store,'--ks-pass','env:GOLD_TEMP_PASS','--out',out,path],once)
      run('bash',['native/android/verify-apk.sh','signed',out])
      return out
    })
    step='首版安装'
    check(!installed()&&device('install',first).includes('Success'))
    owned=true
    launch()
    step='首版选择大字'
    await tap('文字大小')
    await tap('大字 · 150%')
    const selected='文字大小，当前大字 · 150%'
    await locate('content-desc',selected)
    step='保留应用数据升级'
    device('shell','am','force-stop',app)
    check(device('install','-r',second).includes('Success'))
    launch()
    step='第二版保留大字与登录控件'
    await locate('content-desc',selected)
    await locate('text','账本地址')
    await tap('文字大小')
    await locate('text','特大 · 200%')
    device('shell','input','keyevent','4')
    await locate('content-desc',selected)
    step='重新启动并核实保留的设置'
    device('shell','am','force-stop',app)
    launch()
    await locate('content-desc',selected)
    await locate('text','账本地址')
  }finally{
    try{
      if(owned)check(device('uninstall',app).includes('Success')&&!installed())
    }finally{rmSync(work,{recursive:true,force:true})}
  }
  console.log('隔离测试签名升级通过，保留大字、取消选择和进程重开均已验证')
}
main().catch(()=>{
  console.error('隔离升级检查未通过 · '+step+'。请检查测试设备及临时副本清理状态。')
  process.exitCode=1
})
