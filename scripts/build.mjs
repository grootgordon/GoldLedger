import {build} from 'esbuild'
import {mkdir,rm,copyFile,readFile,writeFile} from 'node:fs/promises'
const online=process.env.GOLD_ONLINE==='1'
const desktop=process.env.GOLD_DESKTOP==='1'
const service=process.env.GOLD_SERVICE_ORIGIN||''
if(service&&(!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(service)||new URL(service).origin!==service))throw Error('GOLD_SERVICE_ORIGIN 只接受 HTTPS 源地址')
if(!desktop)await bundle('dist/web/',true,true)
await bundle(desktop?'desktop/www/':'www/',online,false)

async function bundle(out,online,hosted){
  const allow=online&&!hosted?'https:'+(desktop?' http://127.0.0.1:*':''):''

  await rm(out,{recursive:true,force:true})
  await mkdir(out+'licenses',{recursive:true})
  await copyFile('LICENSE',out+'licenses/AGPL-3.0-only.txt')
  for(const name of ['pinyin-pro','fflate'])await copyFile('licenses/'+name+'.txt',out+'licenses/'+name+'.txt')
  for(const f of ['journal-export.js','transfer.js','overview.js','parties.js','book14.js','date-picker.js','native-menu.js','views15.js','entry14.js','card-order.js','tags15.js','ledger14.js'])await copyFile('src/'+(online&&f==='transfer.js'?'connection.js':f),out+f)
  let html=await readFile('src/index.html','utf8')
  if(online)html=html.replace('正在打开本机账本…','正在连接企业服务…').replace('<title>黄金账户','<title>黄金账户 · 联网版')
  if(!desktop){
    if(!hosted)await copyFile('src/unavailable.html',out+'unavailable.html')
    await copyFile('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png',out+'touch.png')
    html=html.replace('<title>',`<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="黄金账户"><link rel="apple-touch-icon" href="touch.png"><title>`)
  }
  await writeFile(out+'index.html',html.replace("default-src 'none';","default-src 'none'; connect-src 'self' "+allow+";"))
  await build({define:{__DESKTOP__:String(desktop),__SERVICE__:JSON.stringify(service)},entryPoints:[online?'src/connected.mjs':'src/native.mjs'],outfile:out+'native.js',bundle:true,format:'iife',globalName:'GoldNative',target:['safari15.4','chrome103'],minify:true,legalComments:'eof'})
  if(hosted){
    await mkdir(out+'enterprise',{recursive:true})
    await copyFile('src/enterprise/index.html',out+'enterprise/index.html')
    await copyFile('src/enterprise/style.css',out+'enterprise/app.css')
    await build({entryPoints:['src/enterprise/app.mjs'],outfile:out+'enterprise/app.js',
      bundle:true,format:'iife',target:['safari15.4','chrome103'],minify:true,legalComments:'eof'})
    await build({entryPoints:['server/operators.js'],outfile:out+'enterprise/admin.js',
      bundle:true,format:'iife',target:['safari15.4','chrome103'],minify:true,legalComments:'eof'})
  }
}
