// Build a local, offline PDF from the dedicated native self-test. No existing screenshots are inputs.
'use strict'
const assert=require('node:assert/strict')
const {execFile}=require('node:child_process')
const {promisify}=require('node:util')
const {readFile,writeFile,mkdtemp,rm,rename,lstat}=require('node:fs/promises')
const {join}=require('node:path')
const {chromium}=require('playwright-core')
const run=promisify(execFile)
const scenes=['democheck-0','pending','confirm','approved','balance']
const app='dist/黄金账户演示.app'
let step='启动'

async function readScene(folder,name){
  const path=join(folder,name+'.png')
  const info=await lstat(path)
  assert.ok(info.isFile()&&info.size>10000&&info.size<5000000)
  const data=await readFile(path)
  assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  const chunks=[]
  let pos=8
  while(pos<data.length){
    const type=data.toString('ascii',pos+4,pos+8)
    assert.ok(['IHDR','IDAT','sRGB','IEND'].includes(type))
    chunks.push(type)
    pos+=data.readUInt32BE(pos)+12
  }
  assert.ok(pos===data.length&&chunks[0]==='IHDR'&&chunks.includes('IDAT')&&chunks.at(-1)==='IEND')
  return 'data:image/png;base64,'+data.toString('base64')
}

async function printSlides(folder){
  const images=await Promise.all(scenes.map(name=>readScene(folder,name)))
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try{
    const page=await browser.newPage({offline:true,viewport:{width:1440,height:810},locale:'zh-CN'})
    await page.emulateMedia({media:'print'})
    await page.setContent(await readFile('demo/slides.html','utf8'))
    const result=await page.evaluate(async images=>{
      const pages=[...document.querySelectorAll('main')]
      for(const [index,slide] of pages.entries()){
        const header=document.createElement('header')
        header.innerHTML='<svg viewBox="0 0 46 46" aria-hidden="true"><rect x="1" y="1" width="44" height="44" rx="13" fill="#185c4e"/><path d="M17 11h12l3 9H14Z M9 23h11l3 10H6Z M26 23h11l3 10H23Z" fill="#f6d387"/></svg>黄金账户'
        const role=document.createElement('span')
        role.textContent=slide.dataset.role
        header.append(role)
        const footer=document.createElement('footer')
        footer.innerHTML='<b>0'+(index+1)+' / 05</b><i></i>示例账本 · Mac 原生界面截图'
        slide.prepend(header)
        slide.append(footer)
        const pic=slide.querySelector('img')
        pic.src=images[index]
        await pic.decode()
      }
      await document.fonts.ready
      const bounds=(el)=>el.getBoundingClientRect()
      return pages.map(slide=>{
        const content=slide.querySelector('section')
        const pic=slide.querySelector('img')
        const space=bounds(slide)
        return {scene:pic.dataset.source,fit:
          bounds(slide.querySelector('header')).bottom+20<bounds(content).top&&
          bounds(slide.querySelector('footer')).top-20>bounds(content).bottom&&
          bounds(content).right+20<=bounds(pic).left&&
          bounds(pic).width>=430&&bounds(pic).bottom<=space.bottom-35&&bounds(pic).top>=space.top+35&&
          content.scrollWidth<=content.clientWidth+1&&slide.scrollWidth<=slide.clientWidth+1}
      })
    },images)
    assert.deepEqual(result.map(r=>r.scene),scenes)
    for(const [i,r] of result.entries()){
      step='第 '+(i+1)+' 页版面'
      assert.ok(r.fit)
    }
    step='页数与元数据'
    const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true,tagged:true,displayHeaderFooter:false})
    assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,scenes.length)
    for(const value of [process.cwd(),process.env.HOME,folder,'file://','127.0.0.1','/JavaScript'])
      if(value)assert.ok(!pdf.includes(value))
    return pdf
  }finally{await browser.close()}
}

async function main(){
  process.umask(0o077)
  assert.equal(process.platform,'darwin')
  assert.ok((await lstat('dist')).isDirectory()&&(await lstat(app)).isDirectory())
  const folder=await mkdtemp('/tmp/gl-scenes-')
  try{
    step='原生自检'
    await run('/usr/bin/codesign',['--verify','--strict',app])
    // Pin the off-screen layout for the PDF without changing the user's saved reading size.
    await run(join(app,'Contents/MacOS/GoldLedgerDemo'),['--check-demo','-readingScale','1.0'],{
      env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME,TMPDIR:folder,GL_DEMO_INSPECT:'1',
        LANG:'en_US.UTF-8'},timeout:210000
    })
    step='离线画面'
    const file=await printSlides(folder)
    step='写入文档'
    const stage=await mkdtemp('dist/.projection-')
    try{
      await writeFile(join(stage,'projection.pdf'),file,{flag:'wx'})
      await rename(join(stage,'projection.pdf'),'dist/三人记账演示.pdf')
    }finally{await rm(stage,{recursive:true,force:true})}
  }finally{await rm(folder,{recursive:true,force:true})}
  console.log('已生成五页横屏文档 dist/三人记账演示.pdf。使用前请逐页核对画面和示例数字。')
}

main().catch(()=>{console.error('未生成投屏文档，请核对本机演示工具和 Chrome。中断于'+step+'。');process.exitCode=1})
