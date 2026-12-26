// Package from a reviewed source allowlist. Never include private/, tool caches,
// platform build trees or the local signing configuration.
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {zipSync} from 'fflate'
import {createHash} from 'node:crypto'
const tracked=(...paths)=>execFileSync('git',['ls-files','-z','--',...paths],{encoding:'utf8'}).split('\0').filter(Boolean)
const read=paths=>Object.fromEntries(paths.map(path=>[path,readFileSync(path)]))
const common=read(['package.json','package-lock.json','LICENSE','PRIVACY.md','docs/online.md',
  'scripts/build.mjs','scripts/mobile-online.sh','capacitor.config.json',...tracked('licenses','src'),
  'src/online-store.mjs','src/connected.mjs','src/connection.js','src/remote.mjs','src/platform.mjs'])
const archive=(name,files)=>{
  const entries=Object.fromEntries(Object.entries(files).map(([path,bytes])=>['GoldLedger/'+path,bytes]))
  writeFileSync('dist/GoldLedger-'+name+'.zip',zipSync(entries))
}
mkdirSync('dist',{recursive:true})
archive('iOS-development-source',{...common,...read([...tracked('ios'),'ios/App/App/GoldSessionPlugin.swift'])})
const web=readdirSync('dist/web',{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>e.parentPath+'/'+e.name)
archive('server',{...common,...read([...web,...tracked('server','tests'),'server/database.mjs','server/ledger.mjs','server/online.mjs',
  'server/operators.html','server/operators.js','tests/online.test.cjs',
  'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'])})

writeFileSync('dist/使用说明.md',readFileSync('docs/online.md'))
const artifacts=['iOS-development-source.zip','macOS-universal.zip','server.zip',
  'Windows-amd64.exe','Windows-arm64.exe','Android-online-debug.apk','licenses.txt']
const checksums=artifacts.map(name=>'GoldLedger-'+name).filter(name=>existsSync('dist/'+name))
  .map(name=>createHash('sha256').update(readFileSync('dist/'+name)).digest('hex')+'  '+name)
writeFileSync('dist/SHA256SUMS',checksums.join('\n')+'\n')
