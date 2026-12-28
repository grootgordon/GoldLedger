// Report locations only. Never echo matches into build logs.
import {readFileSync,existsSync,lstatSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {isUtf8} from 'node:buffer'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const git=(...args)=>execFileSync('git',args,{maxBuffer:64*1024*1024,stdio:'pipe'})
let failures=0
const patterns=[
  /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^/\\\s]+/i,
  /父亲|爸爸|我家|亲属经营|我爸|我妈|父母/,
  /(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)\d{16,19}(?!\d)/,
  /-----BEGIN [^\n]*PRIVATE KEY-----|(?:ghp_|github_pat_)[A-Za-z0-9_]{25,}|\bgl1_[\w-]{43}\b/,
  /[\w.+-]+@(?!2x\.png|users\.noreply\.github\.com\b|example\.(?:org|com)\b)[\w.-]+\.[a-z]{2,}/i
]
function inspect(name,bytes){
  if(bytes.includes(0))return
  for(const [i,line] of bytes.toString().split('\n').entries()){
    if(patterns.some(p=>p.test(line))){failures++;console.error('请复核',name,i+1)}
  }
}

function inspectFiles(names,read,staged=new Set()){
  for(const [index,name] of names.entries()){
    if(/^(licenses\/|LICENSE$|scripts\/privacy.mjs$|package-lock.json$)/.test(name))continue
    if(/\.(?:goldbackup|sqlite|db|jks|keystore|pem|p12|zip|log|csv|xlsx|apk)$|(^|\/)\.env/i.test(name)){
      failures++;console.error('敏感文件类型，文件序号',index);continue
    }
    const label='文件 #'+index
    inspect(label,Buffer.from(name))
    const data=read(name)
    if(data)inspect(label,data)
    if(staged.has(name))inspect('已暂存 '+label,git('show',':'+name))
  }
}

function repository(message){
  const names=git('ls-files','--cached','--others','--exclude-standard','-z').toString().split('\0').filter(Boolean)
  const staged=new Set(git('diff','--cached','--name-only','--diff-filter=ACMR','-z').toString().split('\0'))
  inspectFiles(names,name=>existsSync(name)&&lstatSync(name).isFile()?readFileSync(name):null,staged)
  inspect('提交记录',git('log','--all','--format=%B'))
  if(message){
    inspect('待提交说明',readFileSync(message))
    for(const role of ['GIT_AUTHOR_IDENT','GIT_COMMITTER_IDENT']){
      if(!/<[^<>]+@users\.noreply\.github\.com>/i.test(git('var',role).toString())){
        failures++
        console.error('请确认已配置开源隐私邮箱',role)
      }
    }
  }
  console.log('已检查索引和提交说明，待复核 '+failures+' 处。请另行审阅图片、作者信息和业务上下文。')
}

async function extracted(){
  // The packaged front page is generated. Check the actual copy received, too.
  const {root,sources,regularFile}=await import('./online-source.mjs')
  const files=sources()
  const page=regularFile(root,'README.md')
  if(page.includes(0)||!isUtf8(page)||!page.toString().trim())throw Error('交付说明必须是非空的 UTF-8 文本')
  files.set('README.md',page)
  inspectFiles([...files.keys()],name=>files.get(name))
  console.log('解压目录仅检查交付清单中的源码和说明，待复核 '+failures+' 处。未检查 Git 索引、历史、作者及清单外文件。')
}

try{
  const message=process.argv[2]?resolve(process.argv[2]):null
  process.chdir(fileURLToPath(new URL('../',import.meta.url)))
  if(existsSync('.git'))repository(message)
  else if(message){
    console.error('复核提交说明需要在项目自己的 Git 工作区执行。')
    process.exitCode=2
  }else await extracted()
  if(failures)process.exitCode=1
}catch{
  console.error('隐私检查未完成，请在本机核实仓库、交付清单及文件是否完整可读。')
  process.exitCode=2
}
