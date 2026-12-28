// Measure an ordinary launch outside the instrumentation runner. Only called from
// test-device.sh with a dedicated emulator, a synthetic logged-in app and adb reverse.
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

const env=process.env
const component='org.goldledger.nativeapp.debug/org.goldledger.nativeapp.MainActivity'
function device(...args){
  return execFileSync(join(env.ANDROID_HOME,'platform-tools','adb'),['-s',env.GOLD_ANDROID_EMULATOR,...args],{
    timeout:18000,encoding:'utf8',maxBuffer:2*1024*1024,stdio:['ignore','pipe','ignore']
  }).trim()
}

function reportedSince(start){
  const output=device('logcat','-d','-t','140','-v','epoch','ActivityTaskManager:I','ActivityManager:I','*:S')
  for(const line of output.split('\n').reverse()){
    const time=Number(line.trim().split(/\s+/,1)[0])
    if(!Number.isFinite(time)||time<start||!line.includes('Fully drawn '+component+':'))continue
    const match=/\+(?:(\d+)s)?(?:(\d+)ms)?\s*$/.exec(line)
    if(match)return 1000*Number(match[1]||0)+Number(match[2]||0)
  }
  return 0
}

function summary(name,samples){
  samples.sort((a,b)=>a-b)
  const values=[samples.reduce((a,b)=>a+b,0)/samples.length,
    ...[.5,.95,.99,1].map(p=>samples[Math.ceil(samples.length*p)-1])]
  console.log(name,samples.length,values.map(v=>v.toFixed(2)).join(' '))
}

let phase='准备'
try{
  const trials=Number(process.argv[2])
  if(![3,20].includes(trials)||env.GOLD_ANDROID_TEST!=='1'||!/^emulator-\d+$/.test(env.GOLD_ANDROID_EMULATOR)
     ||!['startup','performance','volumePerformance'].includes(env.GOLD_ANDROID_CASE)
     ||env.GOLD_ANDROID_RELAY_PORT||device('shell','getprop','ro.kernel.qemu')!=='1')throw Error()
  const {origin}=JSON.parse(readFileSync(env.GOLD_ANDROID_FIXTURE,'utf8'))
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error()
  const port='tcp:'+new URL(origin).port
  if(!device('reverse','--list').split(/\r?\n/).some(row=>row.trim().endsWith(' '+port+' '+port)))throw Error()
  const first=[],ready=[]
  for(let i=1;i<=trials;i++){
    phase='启动 '+i
    const start=Number(device('shell','date','+%s.%3N'))
    if(!Number.isFinite(start))throw Error()
    const result=device('shell','am','start','-W','-S','-n',component)
    if(!/Status:\s+ok/.test(result)||!result.includes(component))throw Error()
    const elapsed=Number(result.match(/\bTotalTime:\s*(\d+)/)?.[1])
    if(!Number.isFinite(elapsed)||elapsed<=0)throw Error()
    phase='完整绘制 '+i
    let drawn=0
    for(let n=0;n<15&&!drawn;n++){
      await delay(220)
      drawn=reportedSince(start)
    }
    if(!drawn||drawn<elapsed)throw Error()
    phase='可操作首页 '+i
    // Validate only the synthetic app's primary action. Never print the UI tree.
    const screen=device('exec-out','uiautomator','dump','/dev/tty')
    if(!screen.includes('package="org.goldledger.nativeapp.debug"')||
        !/<node\b[^>]*text="记一笔"[^>]*enabled="true"/.test(screen))throw Error()
    first.push(elapsed)
    ready.push(drawn)
  }
  summary('system_initial_draw',first)
  summary('system_fully_drawn',ready)
}catch{
  console.error('独立启动计时未完成 · '+phase)
  process.exitCode=1
}
