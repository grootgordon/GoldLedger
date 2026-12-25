import {Capacitor,registerPlugin} from '@capacitor/core'
import {App} from '@capacitor/app'
import {CapacitorSQLite,SQLiteConnection} from '@capacitor-community/sqlite'
import {pinyin} from 'pinyin-pro'
import {BookStore} from './storage.mjs'

import {cloudService} from './cloud.mjs'
import {browserStore} from './browser-store.mjs'
export {packBook,unpackBook,fileLimit} from './portable.mjs'
export const browser=!Capacitor.isNativePlatform()
export const android=Capacitor.getPlatform()==='android'
export const service=browser?cloudService(location.origin):android&&__SERVICE__?cloudService(__SERVICE__):null
const sqlite=new SQLiteConnection(CapacitorSQLite)
const database='goldledger'
const Backup=registerPlugin('GoldBackup')
const datePicker=registerPlugin('GoldDatePicker')
export const pickDate=Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable('GoldDatePicker')
  ? options=>datePicker.pick(options) : null
async function connect(){
  if(browser)return browserStore()
  const active=(await sqlite.checkConnectionsConsistency()).result && (await sqlite.isConnection(database,false)).result
  const db=active?await sqlite.retrieveConnection(database,false):await sqlite.createConnection(database,false,'no-encryption',1,false)
  if(!(await db.isDBOpen()).result)await db.open()
  const store=new BookStore(db)
  await store.init()
  return store
}
let connection
export function open(){return connection??=connect().catch(e=>{connection=null;throw e})}
async function closeForSnapshot(){
  const store=await open()
  const checkpoint=await store.db.query('PRAGMA wal_checkpoint(TRUNCATE)')
  if((checkpoint.values||[]).some(r=>Number(r.busy||0)!==0))throw Error('Database busy')
  await sqlite.closeConnection(database,false)
  connection=null
}
export async function saveBackup(){
  await closeForSnapshot()
  try{return await Backup.save()}finally{await open()}
}
export async function pickBackup(){return await Backup.pick()}
export async function discardBackup(){return await Backup.discard()}
export async function restoreBackup(validate){
  let activated=false
  await closeForSnapshot()
  try{
    await Backup.activate()
    activated=true
    await open()
    return await validate()
  }catch(e){
    if(activated){
      try{if((await sqlite.isConnection(database,false)).result){await sqlite.closeConnection(database,false)}connection=null;await Backup.rollback();await open()}
      catch(rollbackError){throw Error('恢复失败，自动回退未完成，请勿卸载：'+rollbackError.message)}
    }else await open()
    throw e
  }
}
if(Capacitor.getPlatform()==='android'){
  App.addListener('backButton',()=>{
    if(!window.handleLedgerBack?.()) App.minimizeApp()
  })
}

export function supplierKeys(name){const clean=s=>s.toLowerCase().replace(/\s/g,'');const full=clean(pinyin(name,{toneType:'none'}));const initial=clean(pinyin(name,{pattern:'first',toneType:'none'}));return {full,initial,group:/^[a-z]/i.test(full)?full[0].toUpperCase():'#'}}

export {makeReport} from './reports.mjs'
export function savePortable(bytes){
  const name='GoldLedger-'+new Date().toISOString().replace(/[:.]/g,'-')+'.goldbook'
  return saveFile({name,bytes},false)
}
export function saveReport(file){return saveFile(file,true)}
async function saveFile({name,bytes},report){
  const type=({'xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','csv':'text/csv;charset=utf-8','zip':'application/zip'})[name.split('.').pop()]||'application/octet-stream'
  if(browser){
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([bytes],{type}))
    link.download=name
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),60000)
    return
  }
  const {Filesystem,Directory}=await import('@capacitor/filesystem')
  const {Share}=await import('@capacitor/share')
  const target={path:android&&report?'goldledger-report.tmp':name,directory:Directory.Cache}
  try{
    for(let i=0;i<bytes.length;i+=49152){
      const data=btoa(String.fromCharCode(...bytes.subarray(i,i+49152)))
      if(i)await Filesystem.appendFile({...target,data})
      else await Filesystem.writeFile({...target,data})
    }
    if(android&&report)return await Backup.saveReport({name,type:type.split(';')[0]})
    const {uri}=await Filesystem.getUri(target)
    await Share.share({files:[uri],title:report?'导出流水':'保存黄金账户便携备份'})
  }finally{
    if(report)await Filesystem.deleteFile(target).catch(()=>{})
  }
}

const choices=registerPlugin('GoldChoices')
export const choose=!browser&&Capacitor.isPluginAvailable('GoldChoices')?options=>choices.show(options):null
