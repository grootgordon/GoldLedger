import {build} from 'esbuild'
import {mkdir,rm,copyFile,readFile,writeFile} from 'node:fs/promises'
const service=process.env.GOLD_SERVICE_ORIGIN||''
if(service&&(!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(service)||new URL(service).origin!==service))throw Error('GOLD_SERVICE_ORIGIN 只接受 HTTPS 源地址')
await rm('www',{recursive:true,force:true})
await mkdir('www')
await mkdir('www/licenses')
await copyFile('LICENSE','www/licenses/AGPL-3.0-only.txt')
await copyFile('licenses/pinyin-pro.txt','www/licenses/pinyin-pro.txt')
await copyFile('licenses/fflate.txt','www/licenses/fflate.txt')
for(const f of ['journal-export.js','transfer.js','overview.js','parties.js','book14.js','date-picker.js','native-menu.js','views15.js','entry14.js','card-order.js','tags15.js','ledger14.js'])await copyFile('src/'+f,'www/'+f)
const html=await readFile('src/index.html','utf8')
await writeFile('www/index.html',html.replace("default-src 'none';","default-src 'none'; connect-src 'self' "+service+";"))
await build({define:{__SERVICE__:JSON.stringify(service)},entryPoints:['src/native.mjs'],outfile:'www/native.js',bundle:true,format:'iife',globalName:'GoldNative',target:['safari15.4','chrome103'],minify:true,legalComments:'eof'})
