import {execFileSync} from 'node:child_process'
import {readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

const result=new Set()
for(const platform of ['windows','darwin']){
  const list=execFileSync('go',['list','-deps','-tags','desktop,production','-f',
    '{{if .Module}}{{.Module.Path}}|{{.Module.Dir}}{{end}}','.'],{
    encoding:'utf8',env:{...process.env,GOOS:platform,CGO_ENABLED:platform==='darwin'?'1':'0'}
  })
  for(const entry of list.trim().split('\n'))if(entry&&!entry.startsWith('goldledger/desktop|'))result.add(entry)
}
result.add('Go|'+execFileSync('go',['env','GOROOT'],{encoding:'utf8'}).trim())
const texts=[]
for(const entry of [...result].sort()){
  const [name,dir]=entry.split('|')
  const files=readdirSync(dir).filter(f=>/^(licen[cs]e|copying|notice)(\.(txt|md))?$/i.test(f))
  if(!files.length)throw Error('请复核许可 '+name)
  for(const f of files)texts.push(name+'\n'+readFileSync(join(dir,f),'utf8'))
}
for(const name of ['AGPL-3.0-only','fflate','pinyin-pro','capacitor-core','capacitor-app','capacitor-share','capacitor-community-sqlite','capacitor-filesystem']){
  texts.push(name+'\n'+readFileSync(name==='AGPL-3.0-only'?'../LICENSE':'../licenses/'+name+'.txt','utf8'))
}
writeFileSync('www/licenses/desktop.txt',texts.join('\n\n'))
