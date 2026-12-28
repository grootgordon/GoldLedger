// Printable rehearsal sheet, built without account or application data.
const {chromium}=require('playwright-core')
const {readFile,mkdir,writeFile,rename,rm,mkdtemp,lstat}=require('node:fs/promises')
const {join}=require('node:path')
const assert=require('node:assert/strict')

async function render(){
  process.umask(0o077)
  await mkdir('dist',{recursive:true})
  assert.ok((await lstat('dist')).isDirectory())
  const stage=await mkdtemp('dist/.handout-')
  try{
    const browser=await chromium.launch({channel:'chrome',headless:true})
    try{
      const page=await browser.newPage({locale:'zh-CN',viewport:{width:794,height:1123},offline:true})
      await page.emulateMedia({media:'print'})
      await page.setContent(await readFile('demo/handout.html','utf8'))
      await page.evaluate(()=>document.fonts.ready)
      const fits=await page.evaluate(()=>{
        const main=document.querySelector('main')
        const end=document.querySelector('footer').getBoundingClientRect().bottom
        return end<=main.clientHeight-25&&main.scrollWidth<=main.clientWidth&&document.body.scrollHeight<=1123
      })
      assert.ok(fits)
      const file=await page.pdf({preferCSSPageSize:true,printBackground:true,tagged:true,displayHeaderFooter:false})
      assert.equal((file.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1)
      for(const value of [process.cwd(),process.env.HOME,'file://'])if(value)assert.ok(!file.includes(value))
      if(process.env.GL_DEMO_INSPECT==='1'){
        const png=await page.screenshot()
        await writeFile(join(require('node:os').tmpdir(),'demo-sheet.png'),png,{flag:'wx'})
      }
      await writeFile(join(stage,'sheet.pdf'),file,{flag:'wx'})
      await rename(join(stage,'sheet.pdf'),'dist/演示速查.pdf')
      console.log('已生成一页 A4 演示速查。')
    }finally{await browser.close()}
  }finally{await rm(stage,{recursive:true,force:true})}
}
render().catch(()=>{console.error('未生成速查，请检查 Chrome、中文字库和单页排版。');process.exitCode=1})
