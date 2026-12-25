// Compile the existing in-app SVG mark into launcher and splash resources.
import {Resvg} from '@resvg/resvg-js'
import {readFileSync,writeFileSync,readdirSync} from 'node:fs'
const mark=readFileSync('src/index.html','utf8').match(/<svg class="logo"[^>]*>(.*?)<\/svg>/)[1]
const res='android/app/src/main/res/',assets='ios/App/App/Assets.xcassets/'
function paint(file,w,h,scale,bg=true){
 const size=Math.round(Math.min(w,h)*scale)
 const str='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'">'+
 (bg?'<rect width="100%" height="100%" fill="#173f33"/>':'')+
 '<g transform="translate('+((w-size)/2)+' '+((h-size)/2)+') scale('+(size/40)+')">'+mark+'</g></svg>'
 writeFileSync(file,new Resvg(str).render().asPng())
}
for(const [density,ratio] of Object.entries({mdpi:1,hdpi:1.5,xhdpi:2,xxhdpi:3,xxxhdpi:4})){
 const path=res+'mipmap-'+density+'/ic_launcher'
 for(const suffix of ['','_round'])paint(path+suffix+'.png',48*ratio,48*ratio,.74)
 paint(path+'_foreground.png',108*ratio,108*ratio,.52,false)
}
for(const dir of readdirSync(res).filter(d=>/^drawable(-port-.*|-land-.*)?$/.test(d))){
 const f=res+dir+'/splash.png',src=readFileSync(f)
 paint(f,src.readUInt32BE(16),src.readUInt32BE(20),.20)
}
paint(assets+'AppIcon.appiconset/AppIcon-512@2x.png',1024,1024,.72)
for(const f of readdirSync(assets+'Splash.imageset').filter(n=>n.endsWith('.png')))paint(assets+'Splash.imageset/'+f,2732,2732,.13)
