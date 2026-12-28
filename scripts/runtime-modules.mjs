// Build-time step following npm ci. Copy only the installed service dependency
// tree, including optional platform binaries and package licenses. Never copy
// a client SDK, build tool, package manager cache, or host node_modules tree.
import {readFileSync,lstatSync,existsSync,mkdirSync,cpSync} from 'node:fs'
import {relative,join,dirname} from 'node:path'
import {createRequire} from 'node:module'

const packages=JSON.parse(readFileSync('package-lock.json','utf8')).packages
function runtime(folder,roots){
  const selected=new Set()
  const visit=(dependency,from='',optional=false)=>{
    if(!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(dependency)||dependency==='.'||dependency==='..')throw Error('依赖名无效')
    let owner=from,item
    for(;;){
      item=(owner?owner+'/':'')+'node_modules/'+dependency
      if(packages[item]&&existsSync(item))break
      if(!owner){
        if(optional)return
        throw Error('运行依赖缺失')
      }
      const parent=owner.lastIndexOf('/node_modules/')
      owner=parent<0?'':owner.slice(0,parent)
    }
    if(selected.has(item))return
    const metadata=packages[item]
    if(!metadata.integrity||!lstatSync(item).isDirectory()||
       JSON.parse(readFileSync(item+'/package.json','utf8')).version!==metadata.version)throw Error('运行依赖版本不符')
    selected.add(item)
    for(const name of Object.keys(metadata.dependencies||{}))visit(name,item)
    for(const name of Object.keys(metadata.optionalDependencies||{}))visit(name,item,true)
    for(const name of Object.keys(metadata.peerDependencies||{})){
      if(!metadata.peerDependenciesMeta?.[name]?.optional)visit(name,item)
    }
  }
  for(const name of roots)visit(name)
  if(selected.has('node_modules/prisma')||selected.has('node_modules/typescript')||
     [...selected].some(p=>p.includes('@capacitor/')))throw Error('运行依赖包含非必要工具')
  mkdirSync(folder)
  for(const item of [...selected].sort()){
    const destination=join(folder,item)
    mkdirSync(dirname(destination),{recursive:true})
    cpSync(item,destination,{recursive:true,errorOnExist:true,force:false,filter(path){
      const suffix=relative(item,path)
      if(suffix==='node_modules'||suffix.startsWith('node_modules/'))return false
      if(lstatSync(path).isSymbolicLink())throw Error('运行依赖包含未审阅的链接')
      return true
    }})
  }
  const load=createRequire(new URL('../'+folder+'/package.json',import.meta.url))
  load('pg')
  if(roots.includes('sharp')){
    load('sharp')
    load('@prisma/adapter-pg')
    load('@prisma/client/runtime/client')
  }
}
mkdirSync('dist',{recursive:true})
runtime('dist/app-deps',['pg','@prisma/adapter-pg','@prisma/client','sharp'])
runtime('dist/backup-deps',['pg'])
