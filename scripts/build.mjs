import {build} from 'esbuild'
import {mkdir,rm,copyFile} from 'node:fs/promises'
await rm('www',{recursive:true,force:true})
await mkdir('www')
await mkdir('www/licenses')
await copyFile('LICENSE','www/licenses/AGPL-3.0-only.txt')
await copyFile('licenses/pinyin-pro.txt','www/licenses/pinyin-pro.txt')
for(const f of ['index.html','book14.js','date-picker.js','views15.js','entry14.js','tags15.js','ledger14.js'])await copyFile('src/'+f,'www/'+f)
await build({entryPoints:['src/native.mjs'],outfile:'www/native.js',bundle:true,format:'iife',globalName:'GoldNative',target:['safari15.4','chrome103'],minify:true,legalComments:'eof'})
