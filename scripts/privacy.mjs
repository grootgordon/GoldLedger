// Report locations only. Never echo matches into build logs.
import {readFileSync,existsSync,lstatSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const git=(...args)=>execFileSync('git',args,{maxBuffer:64*1024*1024})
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
const names=git('ls-files','--cached','--others','--exclude-standard','-z').toString().split('\0').filter(Boolean)
const staged=new Set(git('diff','--cached','--name-only','--diff-filter=ACMR','-z').toString().split('\0'))
for(const [index,name] of names.entries()){
  if(/^(licenses\/|LICENSE$|scripts\/privacy.mjs$|package-lock.json$)/.test(name))continue
  if(/\.(?:goldbackup|sqlite|db|jks|keystore|pem|p12|zip|log|csv|xlsx|apk)$|(^|\/)\.env/i.test(name)){
    failures++;console.error('敏感文件类型，文件序号',index);continue
  }
  const label='文件 #'+index
  inspect(label,Buffer.from(name))
  if(existsSync(name)&&lstatSync(name).isFile())inspect(label,readFileSync(name))
  if(staged.has(name))inspect('已暂存 '+label,git('show',':'+name))
}
inspect('提交记录',git('log','--all','--format=%B'))
if(process.argv[2]){
  inspect('待提交说明',readFileSync(process.argv[2]))
  for(const role of ['GIT_AUTHOR_IDENT','GIT_COMMITTER_IDENT']){
    if(!/<[^<>]+@users\.noreply\.github\.com>/i.test(git('var',role).toString())){
      failures++
      console.error('请确认已配置开源隐私邮箱',role)
    }
  }
}
console.log('已检查索引和提交说明，待复核 '+failures+' 处。请另行审阅图片、作者信息和业务上下文。')
process.exitCode=failures?1:0
